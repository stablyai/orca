// Evaluated worker source travels with desktop and daemon bundles without a separate entry point.
// Opens the live journal read-only so VACUUM INTO never blocks writers or readers.
export const journalVacuumWorkerSource = `
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  rmSync,
  statSync
} = require('node:fs');
const { dirname } = require('node:path');

const {
  sourcePath,
  compactPath,
  doneKey,
  doneStamp,
  expectedSchemaVersion,
  expectedFileRevision
} = workerData;

function cleanupCompact() {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try { rmSync(compactPath + suffix, { force: true }); } catch {}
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
    walSize,
    hasRollbackJournal: existsSync(p + '-journal')
  };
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
    maxEventSeq: max('SELECT MAX(sequence) AS m FROM journal_events'),
    maxMetaRowId: max('SELECT MAX(rowid) AS m FROM agent_session_store_meta')
  };
}

const startedAt = performance.now();
(function run() {
try {
  const beforeRev = readFileRevision(sourcePath);
  if (
    beforeRev.walSize !== 0 ||
    beforeRev.hasRollbackJournal ||
    beforeRev.dev !== expectedFileRevision.dev ||
    beforeRev.ino !== expectedFileRevision.ino ||
    beforeRev.size !== expectedFileRevision.size ||
    beforeRev.mtimeNs !== expectedFileRevision.mtimeNs ||
    beforeRev.ctimeNs !== expectedFileRevision.ctimeNs
  ) {
    parentPort.postMessage({ type: 'stale', reason: 'source-changed-before-vacuum' });
    parentPort.close();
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
  if (
    afterRev.walSize !== 0 ||
    afterRev.hasRollbackJournal ||
    afterRev.dev !== expectedFileRevision.dev ||
    afterRev.ino !== expectedFileRevision.ino ||
    afterRev.size !== expectedFileRevision.size ||
    afterRev.mtimeNs !== expectedFileRevision.mtimeNs ||
    afterRev.ctimeNs !== expectedFileRevision.ctimeNs
  ) {
    cleanupCompact();
    parentPort.postMessage({ type: 'stale', reason: 'source-changed-during-vacuum' });
    parentPort.close();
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

  parentPort.postMessage({
    type: 'done',
    compactSize: statSync(compactPath).size,
    logicalRevision,
    durationMs: performance.now() - startedAt
  });
  parentPort.close();
} catch (error) {
  cleanupCompact();
  parentPort.postMessage({
    type: 'error',
    message: error instanceof Error ? error.message : String(error)
  });
  parentPort.close();
}
})();
`
