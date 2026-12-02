// Evaluated child-process source travels with desktop and daemon bundles without an extra entry point.
// Runs under ELECTRON_RUN_AS_NODE=1 via @orca/process-host so abort/parent death kills native VACUUM INTO.
export const journalVacuumWorkerSource = `
const { DatabaseSync } = require('node:sqlite');
const { Worker } = require('node:worker_threads');
const { constants: osConstants, setPriority } = require('node:os');
const {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync
} = require('node:fs');
const { dirname, join } = require('node:path');

const data = JSON.parse(readFileSync(0, 'utf8'));
const {
  sourcePath,
  compactDir,
  runId,
  parentPid,
  doneKey,
  doneStamp,
  expectedSchemaVersion,
  expectedStatRevision
} = data;

const compactPath = join(
  compactDir,
  '.journal-domain-compact-' + process.pid + '-' + parentPid + '-' + runId + '.db'
);

try { setPriority(0, osConstants.priority.PRIORITY_LOW); } catch {}

// Kill this child even while its main thread is blocked inside synchronous C++ VACUUM INTO.
const watchdog = new Worker(\`
  const { workerData } = require('node:worker_threads');
  setInterval(() => {
    if (process.platform !== 'win32' && process.ppid !== workerData.parentPid) {
      try { process.kill(process.pid, 'SIGKILL'); } catch {}
      return;
    }
    try {
      process.kill(workerData.parentPid, 0);
    } catch (err) {
      if (err && err.code === 'ESRCH') {
        try { process.kill(process.pid, 'SIGKILL'); } catch {}
      }
    }
  }, 100);
\`, { eval: true, workerData: { parentPid } });
watchdog.unref();

function sendAndExit(payload) {
  process.stdout.write(JSON.stringify(payload) + '\\n', () => process.exit(0));
}

function cleanupCompact() {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try { rmSync(compactPath + suffix, { force: true }); } catch {}
  }
}

function readChangeCounter(p) {
  let fd;
  try {
    fd = openSync(p, 'r');
    const buf = Buffer.alloc(4);
    return readSync(fd, buf, 0, 4, 24) === 4 ? buf.readUInt32BE(0) : -1;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readFileRevision(p) {
  const st = lstatSync(p, { bigint: true });
  const walSize = existsSync(p + '-wal') ? Number(lstatSync(p + '-wal', { bigint: true }).size) : 0;
  return {
    dev: String(st.dev),
    ino: String(st.ino),
    size: String(st.size),
    mtimeNs: String(st.mtimeNs),
    ctimeNs: String(st.ctimeNs),
    changeCounter: readChangeCounter(p),
    walSize,
    hasRollbackJournal: existsSync(p + '-journal')
  };
}

function statRevMatches(rev) {
  return (
    rev.walSize === 0 &&
    !rev.hasRollbackJournal &&
    rev.changeCounter >= 0 &&
    rev.dev === expectedStatRevision.dev &&
    rev.ino === expectedStatRevision.ino &&
    rev.size === expectedStatRevision.size &&
    rev.mtimeNs === expectedStatRevision.mtimeNs &&
    rev.ctimeNs === expectedStatRevision.ctimeNs
  );
}

function fsyncPath(p) {
  let fd;
  try {
    fd = openSync(p, 'r+');
    fsyncSync(fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function fsyncDir(dir) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
  } catch (err) {
    const code = err && err.code ? String(err.code) : '';
    if (code !== 'EINVAL' && code !== 'EPERM' && code !== 'EBADF' && code !== 'EROFS') throw err;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readCounts(db) {
  const count = (t) => Number(db.prepare('SELECT COUNT(*) AS c FROM ' + t).get().c);
  return {
    journalItems: count('journal_items'),
    records: count('agent_session_records'),
    chatState: count('journal_chat_state')
  };
}

function readLogicalRevision(db) {
  const max = (sql) => Number((db.prepare(sql).get() || {}).m || 0);
  return {
    maxItemRowId: max('SELECT MAX(rowid) AS m FROM journal_items'),
    maxRecordRowId: max('SELECT MAX(rowid) AS m FROM agent_session_records'),
    maxChatRowId: max('SELECT MAX(rowid) AS m FROM journal_chat_state'),
    maxEventRowId: max('SELECT MAX(rowid) AS m FROM journal_events'),
    maxMetaRowId: max('SELECT MAX(rowid) AS m FROM agent_session_store_meta')
  };
}

const startedAt = performance.now();
(function run() {
  try {
    const beforeRev = readFileRevision(sourcePath);
    if (!statRevMatches(beforeRev)) {
      sendAndExit({ type: 'stale', reason: 'source-changed-before-vacuum' });
      return;
    }

    cleanupCompact();

    let expectedCounts;
    let logicalRevision;
    const source = new DatabaseSync(sourcePath, { readOnly: true });
    try {
      source.exec('PRAGMA busy_timeout = 0');
      expectedCounts = readCounts(source);
      logicalRevision = readLogicalRevision(source);
      if (Number(source.prepare('PRAGMA auto_vacuum').get().auto_vacuum) !== 2) {
        source.exec('PRAGMA auto_vacuum = INCREMENTAL');
      }
      source.prepare('VACUUM INTO ?').run(compactPath);
    } finally {
      source.close();
    }

    const afterRev = readFileRevision(sourcePath);
    if (!statRevMatches(afterRev) || afterRev.changeCounter !== beforeRev.changeCounter) {
      cleanupCompact();
      sendAndExit({ type: 'stale', reason: 'source-changed-during-vacuum' });
      return;
    }

    const stampDb = new DatabaseSync(compactPath);
    try {
      stampDb.exec('PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;');
      stampDb.prepare('INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)').run(doneKey, doneStamp);
    } finally {
      stampDb.close();
    }

    const verifyDb = new DatabaseSync(compactPath, { readOnly: true });
    try {
      const quickCheck = verifyDb.prepare('PRAGMA quick_check').all();
      if (quickCheck.length !== 1 || quickCheck[0].quick_check !== 'ok') {
        throw new Error('compacted journal failed quick_check');
      }
      const uv = Number(verifyDb.prepare('PRAGMA user_version').get().user_version);
      if (uv !== expectedSchemaVersion) {
        throw new Error('compacted journal user_version mismatch: ' + uv);
      }
      const av = Number(verifyDb.prepare('PRAGMA auto_vacuum').get().auto_vacuum);
      if (av !== 2) {
        throw new Error('compacted journal auto_vacuum mismatch: ' + av);
      }
      const actualCounts = readCounts(verifyDb);
      if (
        actualCounts.journalItems !== expectedCounts.journalItems ||
        actualCounts.records !== expectedCounts.records ||
        actualCounts.chatState !== expectedCounts.chatState
      ) {
        throw new Error('compacted journal row-count parity mismatch');
      }
      const stamped = verifyDb.prepare('SELECT value FROM agent_session_store_meta WHERE key=?').get(doneKey);
      if (!stamped || stamped.value !== doneStamp) {
        throw new Error('compacted journal missing done marker');
      }
    } finally {
      verifyDb.close();
    }

    if (process.platform !== 'win32') {
      try { chmodSync(compactPath, 0o600); } catch {}
    }
    fsyncPath(compactPath);
    fsyncDir(dirname(compactPath));

    sendAndExit({
      type: 'done',
      compactPath,
      compactSize: statSync(compactPath).size,
      changeCounter: beforeRev.changeCounter,
      logicalRevision,
      durationMs: performance.now() - startedAt
    });
  } catch (error) {
    cleanupCompact();
    sendAndExit({
      type: 'error',
      message: error instanceof Error ? error.message : String(error)
    });
  }
})();
`
