// Evaluated child-process source travels with desktop and daemon bundles without an extra entry point.
// Runs under ELECTRON_RUN_AS_NODE=1 via @orca/process-host so abort/parent death kills native VACUUM INTO.
export const journalVacuumWorkerSource = `
const { DatabaseSync } = require('node:sqlite');
const { Worker } = require('node:worker_threads');
const { constants: osConstants, setPriority } = require('node:os');
const { dirname, join } = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  constants,
  readFileSync,
  readSync,
  statSync,
  writeFileSync
} = require('node:fs');

const data = JSON.parse(readFileSync(0, 'utf8'));
const {
  sourcePath,
  compactPath,
  parentPid,
  doneKey,
  doneStamp,
  expectedSchemaVersion,
  expectedStatRevision
} = data;

process.umask(0o077);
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

function optionalStat(p) {
  try { return lstatSync(p, { bigint: true }); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function readFileRevision(p) {
  const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const initial = fstatSync(fd, { bigint: true });
    if (!initial.isFile()) throw new Error('invalid journal file');
    const buf = Buffer.alloc(4);
    if (readSync(fd, buf, 0, 4, 24) !== 4) throw new Error('invalid SQLite header');
    const wal = optionalStat(p + '-wal');
    const walSize = wal ? (wal.isFile() ? Number(wal.size) : -1) : 0;
    const hasRollbackJournal = Boolean(optionalStat(p + '-journal'));
    const current = lstatSync(p, { bigint: true });
    if (initial.dev !== current.dev || initial.ino !== current.ino ||
        initial.ctimeNs !== current.ctimeNs || initial.mtimeNs !== current.mtimeNs ||
        initial.size !== current.size) throw new Error('journal changed during revision read');
    return {
      dev: String(initial.dev), ino: String(initial.ino), size: String(initial.size),
      mtimeNs: String(initial.mtimeNs), ctimeNs: String(initial.ctimeNs),
      changeCounter: buf.readUInt32BE(0), walSize, hasRollbackJournal
    };
  } finally {
    closeSync(fd);
  }
}

function statRevMatches(rev) {
  return (
    rev.walSize === 0 &&
    !rev.hasRollbackJournal &&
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

(function run() {
  try {
    writeFileSync(join(dirname(compactPath), 'copy-' + process.pid), '', { flag: 'wx', mode: 0o600 });
    const beforeRev = readFileRevision(sourcePath);
    if (!statRevMatches(beforeRev)) {
      sendAndExit({ type: 'stale', reason: 'source-changed-before-vacuum' });
      return;
    }

    let expectedCounts;
    let logicalRevision;
    // The caller owns a checkpointed, quiescent source. Immutable mode keeps SQLite from creating source sidecars.
    const sourceUri = pathToFileURL(sourcePath);
    sourceUri.searchParams.set('immutable', '1');
    const source = new DatabaseSync(sourceUri.href, { readOnly: true });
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
      sendAndExit({ type: 'stale', reason: 'source-changed-during-vacuum' });
      return;
    }

    const stampDb = new DatabaseSync(compactPath);
    try {
      stampDb.exec('PRAGMA synchronous = FULL; PRAGMA fullfsync = ON; PRAGMA journal_mode = DELETE;');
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

    fsyncPath(compactPath);

    sendAndExit({
      type: 'done',
      compactSize: statSync(compactPath).size,
      changeCounter: beforeRev.changeCounter,
      logicalRevision
    });
  } catch (error) {
    sendAndExit({
      type: 'error',
      message: error instanceof Error ? error.message : String(error)
    });
  }
})();
`
