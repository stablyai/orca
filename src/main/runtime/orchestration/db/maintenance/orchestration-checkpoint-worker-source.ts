// Evaluated source for the orchestration WAL checkpoint worker: a passive checkpoint never blocks the writer.
// Older SQLite runs NOOP as a real checkpoint, and 3.51.0-3.51.2 can corrupt a WAL reset that overlaps
// one, so those are refused here; the exit hands checkpoints back to main.
export const checkpointWorkerSource = `
const { statSync } = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(workerData.filename);
if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal') {
  throw new Error('orchestration database is not in WAL mode');
}
const [major, minor, patch] = db.prepare('SELECT sqlite_version() AS v').get().v.split('.').map(Number);
if (!(major > 3 || (major === 3 && (minor > 51 || (minor === 51 && patch >= 3))))) {
  throw new Error('SQLite ' + major + '.' + minor + '.' + patch + ' cannot checkpoint off the writer');
}
// As the runtime: its commits (reclaim steps) sync at checkpoints, not at each commit.
db.exec('PRAGMA busy_timeout = 1000; PRAGMA synchronous = NORMAL;');
const frames = db.prepare('PRAGMA wal_checkpoint(NOOP)');
const checkpoint = db.prepare('PRAGMA wal_checkpoint(PASSIVE)');
const version = db.prepare('PRAGMA data_version');
const freePages = db.prepare('PRAGMA freelist_count');
frames.get();
// Asked only at the end of a clean quit: a commit from this connection moves main's data_version, which resets
// caches that rebuild from all history, so none runs while the app is in use. Short write transactions that never
// wait, then a truncating checkpoint so the next launch has no large WAL to replay.
parentPort?.on('message', (message) => {
  if (message?.type !== 'reclaim') return;
  const until = Date.now() + workerData.reclaimBudgetMs;
  let pages = 0;
  db.exec('PRAGMA busy_timeout = 0');
  try {
    do {
      db.exec('PRAGMA incremental_vacuum(' + workerData.reclaimPages + ')');
      pages += workerData.reclaimPages;
    } while (pages < workerData.reclaimMaxPages && Date.now() < until && freePages.get().freelist_count > 0);
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  } catch {
    // A busy writer or a failing step: the next quit tries again.
  } finally {
    db.exec('PRAGMA busy_timeout = 1000');
  }
  idleSince = null;
  parentPort.postMessage({ type: 'reclaimed' });
});
let failures = 0;
let interval = workerData.busyMs;
let seen = version.get().data_version;
// Commits that landed during a checkpoint leave a tail, and the WAL restarts only once it drains.
let owed = false;
// The WAL as the last checkpoint left it; frames since then belong to the same WAL only until a restart.
let last = null;
let idleSince = null;
const run = (before) => {
  const state = checkpoint.get();
  const after = frames.get();
  // A commit already restarted the WAL: nothing is owed.
  const restarted = after.log < state.log || after.checkpointed < state.checkpointed;
  // A catch-up asks again only while it makes progress; a reader can pin the tail.
  // A commit after this sample can still leave a tail in this WAL, so the debt stands until a restart or an empty WAL.
  owed = !restarted && state.checkpointed > before.checkpointed;
  last = after;
};
const retireIfIdle = (paused, pending) => {
  if (!paused || owed || pending >= workerData.batchFrames) {
    idleSince = null;
    return false;
  }
  const now = Date.now();
  if (idleSince === null) {
    idleSince = now;
    return false;
  }
  if (now - idleSince < workerData.idleRetireMs) {
    return false;
  }
  let walMtimeMs = -1;
  let walSize = -1;
  try {
    const info = statSync(workerData.filename + '-wal');
    walMtimeMs = info.mtimeMs;
    walSize = info.size;
  } catch {}
  try { db.close(); } catch {}
  parentPort?.postMessage({ type: 'idle-exit', walMtimeMs, walSize });
  process.exit(0);
};
const tick = () => {
  try {
    // Changes only when another connection commits.
    const current = version.get().data_version;
    const paused = current === seen;
    const state = frames.get();
    const pending = state.log - state.checkpointed;
    // Main's commit restarted the WAL since that checkpoint: what waits now is a new batch, not its tail.
    if (owed && last && (state.log < last.log || state.checkpointed < last.checkpointed)) {
      owed = false;
    }
    if (pending >= workerData.batchFrames || (owed && paused && pending > 0)) {
      run(state);
      idleSince = null;
    } else if (pending === 0) {
      owed = false;
      if (retireIfIdle(paused, pending)) return;
    } else if (retireIfIdle(paused, pending)) {
      return;
    }
    failures = 0;
    interval = owed ? workerData.catchUpMs : !paused ? workerData.busyMs : Math.min(interval * 2, workerData.idleMs);
    seen = current;
  } catch (error) {
    // Exiting hands checkpoints back to main rather than letting the WAL grow.
    if (++failures >= 3) throw error;
  }
  // Cap successful idle polls at retirement without shortening retries on a busy database.
  const delay = failures || idleSince === null
    ? interval
    : Math.min(interval, Math.max(1, workerData.idleRetireMs - (Date.now() - idleSince)));
  setTimeout(tick, delay);
};
setTimeout(tick, interval);
`
