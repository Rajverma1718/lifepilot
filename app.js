import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  sendEmailVerification,
  updateProfile
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  onSnapshot,
  setDoc,
  runTransaction
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import {
  getStorage,
  ref,
  uploadBytes,
  getBlob,
  deleteObject
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-storage.js';
import { firebaseConfig } from './firebase-config.js';
import { mountFamily } from './family.js';
import {
  emptyData,
  escapeHTML as esc,
  dueItems,
  report,
  nextDue,
  csvReport
} from './model.js';

const fb = initializeApp(firebaseConfig),
  auth = getAuth(fb),
  db = getFirestore(fb),
  storage = getStorage(fb),
  root = document.querySelector('#app');

let user = null,
  data = emptyData(),
  view = 'dashboard',
  ready = false,
  unsubscribe = null,
  epoch = 0,
  busy = false,
  cloudMessage = 'Connecting…';

const deadline = (promise, ms = 12000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Connection timed out. Check your internet connection and retry.')),
      ms
    );
    promise.then(
      v => {
        clearTimeout(timer);
        resolve(v);
      },
      e => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });

function errorText(e) {
  return (
    {
      'permission-denied': 'Access denied by the database rules.',
      'auth/invalid-credential': 'Email or password is incorrect.',
      'auth/email-already-in-use': 'This email already has an account. Use Login or reset your password.',
      'auth/popup-closed-by-user': 'Google sign-in was closed. Please retry.',
      'auth/unauthorized-domain': 'This website domain needs to be authorised in Firebase Authentication.',
      'auth/operation-not-allowed': 'This sign-in method is disabled.',
      'auth/network-request-failed': 'Could not reach the sign-in service. Check your connection.',
      'storage/unauthorized': 'You do not have access to this file.'
    }[e.code] ||
    e.message ||
    'An unexpected error occurred.'
  );
}

function authPage() {
  root.innerHTML =
    '<div class="auth-wrap"><section class="auth-card"><div class="logo">LP</div><h1>LifePilot</h1><p>Make room for what matters.</p><div class="auth-tabs"><button id="login" class="active">Login</button><button id="signup">Sign up</button></div><form id="auth-form"><label>Email<input name="email" type="email" autocomplete="email" required></label><label>Password<input name="password" type="password" autocomplete="current-password" minlength="6" required></label><label id="name-label" hidden>Full name<input name="name" maxlength="80" autocomplete="name"></label><button class="primary" id="continue">Log in</button><button type="button" class="google" id="google">Continue with Google</button><button type="button" class="link" id="reset">Forgot password?</button><p id="auth-message" role="status"></p></form><small>Your personal workspace. AI features are coming later.</small></section></div>';

  let signup = false,
    pending = false;
  const form = root.querySelector('form'),
    msg = root.querySelector('#auth-message');

  const run = async fn => {
    if (pending) return;
    pending = true;
    form.querySelectorAll('button').forEach(b => (b.disabled = true));
    msg.textContent = 'Connecting securely…';
    try {
      await deadline(fn(), 20000);
    } catch (e) {
      msg.textContent = errorText(e);
    } finally {
      pending = false;
      form.querySelectorAll('button').forEach(b => (b.disabled = false));
    }
  };

  for (const mode of ['login', 'signup']) {
    root.querySelector('#' + mode).onclick = () => {
      signup = mode === 'signup';
      root.querySelector('#name-label').hidden = !signup;
      form.elements.namedItem('name').required = signup;
      form.password.autocomplete = signup ? 'new-password' : 'current-password';
      root.querySelector('#continue').textContent = signup ? 'Create account' : 'Log in';
      root.querySelectorAll('.auth-tabs button').forEach(b => b.classList.toggle('active', b.id === mode));
      msg.textContent = '';
    };
  }

  form.onsubmit = e => {
    e.preventDefault();
    run(async () => {
      const v = Object.fromEntries(new FormData(form));
      if (signup) {
        const result = await createUserWithEmailAndPassword(auth, v.email.trim(), v.password);
        await updateProfile(result.user, { displayName: v.name.trim() });
        await sendEmailVerification(result.user);
        if (user) render();
      } else {
        await signInWithEmailAndPassword(auth, v.email.trim(), v.password);
      }
    });
  };

  root.querySelector('#google').onclick = () => run(() => signInWithPopup(auth, new GoogleAuthProvider()));

  root.querySelector('#reset').onclick = () => {
    const email = form.email.value.trim();
    if (!email) {
      msg.textContent = 'Enter your email address first.';
      return;
    }
    run(async () => {
      await sendPasswordResetEmail(auth, email);
      msg.textContent = 'If your account supports password login, a reset link will arrive in your inbox.';
    });
  };
}

function notice(text) {
  const el = document.querySelector('#notice');
  if (el) {
    el.textContent = text;
    el.hidden = false;
  }
}

function connect() {
  unsubscribe?.();
  ready = false;
  cloudMessage = 'Connecting to your private workspace…';
  render();
  const uid = user.uid,
    version = ++epoch;

  const timer = setTimeout(() => {
    if (version === epoch && !ready) {
      cloudMessage = 'The cloud is taking longer than expected. Retry or check your connection.';
      render();
    }
  }, 10000);

  unsubscribe = onSnapshot(
    doc(db, 'users', uid, 'private', 'life'),
    { includeMetadataChanges: true },
    snapshot => {
      if (version !== epoch) return;
      clearTimeout(timer);
      data = snapshot.exists() ? { ...emptyData(), ...snapshot.data() } : emptyData();
      for (const key of ['tasks', 'bills', 'documents']) {
        data[key] = data[key].map(x => ({ ...x, id: String(x.id) }));
      }
      ready = !snapshot.metadata.fromCache;
      cloudMessage = ready ? 'Cloud connected' : 'Offline — waiting for a confirmed cloud connection';
      render();
    },
    error => {
      if (version !== epoch) return;
      clearTimeout(timer);
      ready = false;
      cloudMessage = errorText(error);
      render();
    }
  );
}

async function commit(next) {
  if (!ready || busy) throw new Error('Wait for the cloud connection before making changes.');
  busy = true;
  try {
    await deadline(
      runTransaction(db, async tx => {
        const target = doc(db, 'users', user.uid, 'private', 'life'),
          latest = await tx.get(target);
        if ((latest.data()?.revision || 0) !== (data.revision || 0)) {
          throw new Error('Your workspace changed on another device. Reload the latest data before saving.');
        }
        next.revision = (data.revision || 0) + 1;
        tx.set(target, next);
      })
    );
    data = next;
    render();
  } finally {
    busy = false;
  }
}

function formModal(title, fields, values, submit) {
  const dialog = document.createElement('dialog');
  dialog.innerHTML =
    '<form><header><h2>' +
    esc(title) +
    '</h2><button type="button" id="cancel" aria-label="Close">×</button></header>' +
    fields
      .map(
        f =>
          '<label>' +
          esc(f.label) +
          (f.options
            ? '<select name="' +
              f.name +
              '">' +
              f.options
                .map(
                  v =>
                    '<option value="' +
                    esc(v) +
                    '" ' +
                    (values[f.name] === v ? 'selected' : '') +
                    '>' +
                    esc(v) +
                    '</option>'
                )
                .join('') +
              '</select>'
            : '<input name="' +
              f.name +
              '" type="' +
              (f.type || 'text') +
              '" ' +
              (f.required === false ? '' : 'required') +
              ' ' +
              (f.type === 'file' ? 'accept=".pdf,image/jpeg,image/png,image/webp"' : 'value="' + esc(values[f.name] || '') + '"') +
              ' ' +
              (f.type === 'number' ? 'min="0" step="0.01"' : '') +
              ' maxlength="200">') +
          '</label>'
      )
      .join('') +
    '<p class="error" role="status"></p><button class="primary" id="save">Save</button></form>';

  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector('#cancel').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const button = dialog.querySelector('#save');
    button.disabled = true;
    try {
      await submit(Object.fromEntries(new FormData(e.target)));
      dialog.close();
    } catch (error) {
      dialog.querySelector('.error').textContent = errorText(error);
    } finally {
      button.disabled = false;
    }
  };
}

const nav = [
  ['dashboard', 'Overview'],
  ['tasks', 'Tasks'],
  ['bills', 'Bills'],
  ['documents', 'Documents'],
  ['family', 'Family space'],
  ['reports', 'Reports'],
  ['settings', 'Settings']
];

function itemList(type) {
  const items = data[type];
  if (!items.length) {
    return (
      '<div class="empty">Nothing here yet. Add your first ' +
      { tasks: 'task', bills: 'bill', documents: 'document' }[type] +
      '.</div>'
    );
  }
  return items
    .map(
      x =>
        '<article class="item"><div><h3>' +
        esc(x.title || x.name) +
        '</h3><p class="meta">' +
        esc(
          type === 'bills'
            ? '₹' + Number(x.amount).toLocaleString('en-IN') + ' · ' + x.frequency + ' · Due ' + x.due
            : type === 'documents'
              ? x.expiry
                ? 'Expires ' + x.expiry
                : 'No expiry date'
              : x.category + ' · Due ' + x.due
        ) +
        '</p><span class="pill">' +
        (type === 'tasks' ? (x.done ? 'Completed' : 'Open') : type === 'bills' ? (x.paid ? 'Paid' : 'Unpaid') : 'Private file') +
        '</span></div><div class="actions">' +
        (type === 'documents'
          ? '<button data-open="' + esc(x.id) + '">Download</button>'
          : '<button data-toggle="' +
            type +
            ':' +
            esc(x.id) +
            '">' +
            (x.done || x.paid ? 'Reopen' : type === 'tasks' ? 'Complete' : 'Mark paid') +
            '</button>') +
        '<button data-edit="' +
        type +
        ':' +
        esc(x.id) +
        '">Edit</button><button data-delete="' +
        type +
        ':' +
        esc(x.id) +
        '">Delete</button></div></article>'
    )
    .join('');
}

function body() {
  if (!ready && view !== 'settings') {
    return (
      '<section class="panel"><h2>Your private workspace</h2><p>' +
      esc(cloudMessage) +
      '</p><button class="primary" id="retry">Retry connection</button><p>Your existing data has not been replaced.</p></section>'
    );
  }
  if (view === 'dashboard') {
    const r = report(data);
    return (
      '<section class="grid">' +
      [
        ['Open tasks', r.open],
        ['Unpaid bills', '₹' + r.unpaid],
        ['Documents', data.documents.length],
        ['Due soon', dueItems(data).length]
      ]
        .map(([label, value]) => '<div class="stat"><label>' + label + '</label><b>' + value + '</b></div>')
        .join('') +
      '</section><section class="layout"><div class="panel"><h2>Next up</h2>' +
      dueItems(data)
        .slice(0, 8)
        .map(x => '<div class="item"><strong>' + esc(x.title) + '</strong><span>' + esc(x.date) + '</span></div>')
        .join('') +
      (dueItems(data).length ? '' : '<p>You are all caught up.</p>') +
      '</div><div class="panel"><h2>Make a little progress</h2><p>Keep your responsibilities in one place.</p><button class="primary" data-add="tasks">Add a task</button><p class="meta">AI assistance is planned for a future release.</p></div></section>'
    );
  }
  if (['tasks', 'bills', 'documents'].includes(view)) {
    return (
      '<section class="panel"><div class="section-title"><h2>' +
      esc(nav.find(n => n[0] === view)[1]) +
      '</h2><button class="primary" data-add="' +
      view +
      '">Add ' +
      { tasks: 'task', bills: 'bill', documents: 'document' }[view] +
      '</button></div>' +
      itemList(view) +
      '</section>'
    );
  }
  if (view === 'family') return '<div id="family-root"></div>';
  if (view === 'reports') {
    const r = report(data);
    return (
      '<section class="panel"><h2>Your activity</h2><p>Completed tasks: ' +
      r.done +
      ' / ' +
      data.tasks.length +
      '</p><p>Paid bills: ' +
      r.paid +
      ' / ' +
      data.bills.length +
      '</p><p>Unpaid amount: ₹' +
      r.unpaid +
      '</p><button id="export-csv" class="primary">Download report (CSV)</button></section>'
    );
  }
  return (
    '<section class="panel"><h2>Account and preferences</h2><p>' +
    esc(user.displayName || 'Your account') +
    ' · ' +
    esc(user.email) +
    '</p><p>Email ' +
    (user.emailVerified ? 'verified' : 'not verified') +
    '</p>' +
    (!user.emailVerified ? '<button id="verify" class="primary">Send verification email</button>' : '') +
    '<h3>Reminders</h3><p>Browser reminders check due tasks, unpaid bills and document expiries while this app is open. Background and email delivery require a server service.</p><button id="notifications" class="primary">Enable browser reminders</button><h3>Backup and restore</h3><p>Backups contain task, bill and document metadata. Uploaded file contents are not included.</p><button id="backup">Download backup</button><button id="restore" ' +
    (!ready ? 'disabled' : '') +
    '>Restore backup</button><h3>Privacy</h3><p>Your personal workspace is private to your account. Family tasks are visible only to members of that family. Uploaded files are restricted to your account.</p></section>'
  );
}

function render() {
  if (!user) return;
  root.innerHTML =
    '<div class="shell"><aside class="side"><div class="brand"><div class="logo">LP</div><div><strong>LifePilot</strong><small>Life, organised</small></div></div><nav class="nav">' +
    nav
      .map(([id, label]) => '<button data-view="' + id + '" class="' + (view === id ? 'active' : '') + '">' + label + '</button>')
      .join('') +
    '</nav><button class="signout" id="logout">Sign out</button></aside><main class="main"><header class="top"><div><h1>' +
    esc(nav.find(n => n[0] === view)?.[1] || 'LifePilot') +
    '</h1><p>' +
    esc(user.displayName || user.email) +
    ' · ' +
    esc(cloudMessage) +
    '</p></div><div class="avatar">' +
    esc((user.displayName || user.email).slice(0, 2).toUpperCase()) +
    '</div></header><p id="notice" role="status" hidden></p>' +
    body() +
    '</main></div>';

  root.querySelectorAll('[data-view]').forEach(b => {
    b.onclick = () => {
      view = b.dataset.view;
      render();
    };
  });

  root.querySelector('#logout').onclick = () => signOut(auth);
  root.querySelector('#retry')?.addEventListener('click', connect);
  root.querySelectorAll('[data-add]').forEach(b => (b.onclick = () => edit(b.dataset.add)));

  root.querySelectorAll('[data-edit]').forEach(b => {
    b.onclick = () => {
      const [type, id] = b.dataset.edit.split(':');
      edit(type, data[type].find(x => x.id === id));
    };
  });

  root.querySelectorAll('[data-toggle]').forEach(b => {
    b.onclick = () =>
      change(async () => {
        const [type, id] = b.dataset.toggle.split(':');
        const next = structuredClone(data),
          item = next[type].find(x => x.id === id),
          key = type === 'tasks' ? 'done' : 'paid';
        item[key] = !item[key];
        if (type === 'bills' && item.paid && ['Monthly', 'Yearly'].includes(item.frequency)) {
          const due = nextDue(item.due, item.frequency);
          if (!next.bills.some(x => x.previousCycle === item.id)) {
            next.bills.push({ ...item, id: crypto.randomUUID(), previousCycle: item.id, due, paid: false });
          }
        }
        await commit(next);
      });
  });

  root.querySelectorAll('[data-delete]').forEach(b => {
    b.onclick = () =>
      change(async () => {
        if (!confirm('Delete this item?')) return;
        const [type, id] = b.dataset.delete.split(':');
        const item = data[type].find(x => x.id === id);
        if (item.path) await deadline(deleteObject(ref(storage, item.path)));
        const next = structuredClone(data);
        next[type] = next[type].filter(x => x.id !== id);
        await commit(next);
      });
  });

  root.querySelectorAll('[data-open]').forEach(b => {
    b.onclick = () =>
      change(async () => {
        const item = data.documents.find(x => x.id === b.dataset.open);
        if (!item.path) throw new Error('This older entry has no uploaded file.');
        download(await deadline(getBlob(ref(storage, item.path))), item.fileName || item.name);
      });
  });

  root.querySelector('#verify')?.addEventListener('click', () =>
    change(async () => {
      await sendEmailVerification(user);
      notice('Verification email sent. After verifying, sign out and sign in again.');
    })
  );

  root.querySelector('#notifications')?.addEventListener('click', () =>
    change(async () => {
      if (!('Notification' in window)) throw new Error('Notifications are not supported in this browser.');
      const permission = await Notification.requestPermission();
      notice(permission === 'granted' ? 'Browser reminders enabled.' : 'Browser reminders were not enabled.');
      remind();
    })
  );

  root.querySelector('#export-csv')?.addEventListener('click', () =>
    download(new Blob([csvReport(data)], { type: 'text/csv;charset=utf-8' }), 'lifepilot-report.csv')
  );

  root.querySelector('#backup')?.addEventListener('click', () =>
    download(new Blob([JSON.stringify({ version: 1, data }, null, 2)], { type: 'application/json' }), 'lifepilot-backup.json')
  );

  root.querySelector('#restore')?.addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = () =>
      change(async () => {
        const parsed = JSON.parse(await input.files[0].text());
        if (parsed.version !== 1 || !['tasks', 'bills', 'documents'].every(k => Array.isArray(parsed.data?.[k]))) {
          throw new Error('This is not a supported LifePilot backup.');
        }
        if (confirm('Replace your current metadata with this backup?')) {
          await commit({ ...emptyData(), ...parsed.data });
        }
      });
    input.click();
  });

  if (view === 'family' && ready) mountFamily(root.querySelector('#family-root'), user);
}

async function change(fn) {
  try {
    await fn();
  } catch (e) {
    notice(errorText(e));
  }
}

function edit(type, item = {}) {
  const common = [
      { name: 'name', label: 'Name' },
      { name: 'due', label: 'Due date', type: 'date' }
    ],
    fields =
      type === 'tasks'
        ? [
            { name: 'title', label: 'Task title' },
            { name: 'category', label: 'Category', options: ['Personal', 'Health', 'Home', 'Work', 'Education', 'Vehicle'] },
            { name: 'due', label: 'Due date', type: 'date' }
          ]
        : type === 'bills'
          ? [
              ...common,
              { name: 'amount', label: 'Amount (₹)', type: 'number' },
              { name: 'frequency', label: 'Frequency', options: ['One time', 'Monthly', 'Yearly'] }
            ]
          : [
              { name: 'name', label: 'Document name' },
              { name: 'expiry', label: 'Expiry date', type: 'date', required: false },
              ...(!item.id ? [{ name: 'file', label: 'PDF or image, up to 10 MB', type: 'file' }] : [])
            ];

  formModal(item.id ? 'Edit item' : 'Add item', fields, item, async values => {
    const next = structuredClone(data),
      id = item.id || crypto.randomUUID();
    let updated = { ...item, ...values, id };
    if (type === 'documents' && !item.id) {
      const file = values.file;
      if (
        !file ||
        file.size === 0 ||
        file.size > 10 * 1024 * 1024 ||
        !['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(file.type)
      ) {
        throw new Error('Choose a PDF, JPEG, PNG or WebP file up to 10 MB.');
      }
      const path = 'users/' + user.uid + '/documents/' + id;
      await deadline(uploadBytes(ref(storage, path), file, { contentType: file.type }), 30000);
      delete updated.file;
      updated.path = path;
      updated.fileName = file.name;
    }
    if (type === 'tasks') updated.done = item.done || false;
    if (type === 'bills') {
      updated.amount = Number(values.amount);
      updated.paid = item.paid || false;
    }
    next[type] = item.id ? next[type].map(x => (x.id === id ? updated : x)) : [...next[type], updated];
    await commit(next);
  });
}

function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function remind() {
  if (!ready || !('Notification' in window) || Notification.permission !== 'granted') return;
  for (const item of dueItems(data)) {
    const key = user.uid + ':' + item.id + ':' + item.date;
    if (sessionStorage.getItem(key)) continue;
    new Notification('LifePilot reminder', { body: item.title + ' · ' + item.date });
    sessionStorage.setItem(key, 'sent');
  }
}

setInterval(remind, 60000);

onAuthStateChanged(auth, next => {
  epoch++;
  unsubscribe?.();
  user = next;
  data = emptyData();
  ready = false;
  if (!user) {
    authPage();
    return;
  }
  if (new URLSearchParams(location.search).has('invite')) view = 'family';
  connect();
});
