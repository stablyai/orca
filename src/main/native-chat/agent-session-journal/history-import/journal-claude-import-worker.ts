import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import type { ClaudeActiveBranchJob } from './journal-claude-active-branch'

const WORKER_FILENAME = 'journal-claude-import-worker-entry.js'
const MAX_ACTIVE_IMPORTS = 2
// A rewrite under the reader (compaction, rewind) settles quickly; read again from the new file.
const SOURCE_CHANGED_ATTEMPTS = 3
const ABORT_GRACE_MS = 1000

type WorkerReply =
  | {
      ok: true
      bytes: Uint8Array
      sourceEmpty: boolean
      sessionId: string | null
      cwd: string | null
    }
  | { ok: false; error: string; changed: boolean }

export type ClaudeActiveBranchImport = {
  items: JournalReplacementItem[]
  sourceEmpty: boolean
  sessionId: string | null
  cwd: string | null
}

let active = 0
// Insertion-ordered, so a cancelled waiter leaves in constant time.
const waiting = new Set<() => void>()

/** Read a Claude transcript's active branch off the main thread, at most two at a time. */
export async function importClaudeActiveBranch(
  job: ClaudeActiveBranchJob,
  signal?: AbortSignal
): Promise<ClaudeActiveBranchImport> {
  for (let attempt = 1; ; attempt++) {
    await acquireSlot(signal)
    try {
      const reply = await runWorker(job, signal)
      if (reply.ok) {
        const { bytes, ...result } = reply
        return {
          items: JSON.parse(
            Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
          ),
          ...result
        }
      }
      if (!reply.changed || attempt >= SOURCE_CHANGED_ATTEMPTS) {
        throw new Error(reply.error)
      }
    } finally {
      releaseSlot()
    }
  }
}

async function acquireSlot(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (active < MAX_ACTIVE_IMPORTS) {
    active++
    return
  }
  // A cancelled wait (e.g. quit aborting acquisitions) leaves the queue so it never starts.
  await new Promise<void>((resolve, reject) => {
    const grant = () => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }
    const cancel = () => {
      waiting.delete(grant)
      reject(signal?.reason)
    }
    waiting.add(grant)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

function releaseSlot(): void {
  const next = waiting.values().next().value
  if (next) {
    waiting.delete(next)
    next()
  } else {
    active--
  }
}

async function runWorker(job: ClaudeActiveBranchJob, signal?: AbortSignal): Promise<WorkerReply> {
  signal?.throwIfAborted()
  const worker = spawnWorkerThread(workerPath(), {
    name: 'orca-claude-history-import',
    workerData: job
  })
  worker.unref()
  const exited = new Promise<void>((resolve) => worker.once('exit', () => resolve()))
  let cancel = () => {}
  try {
    return await new Promise<WorkerReply>((resolve, reject) => {
      cancel = () => reject(signal?.reason)
      signal?.addEventListener('abort', cancel, { once: true })
      worker.once('message', resolve)
      worker.once('error', reject)
      void exited.then(() => reject(new Error('Claude history import stopped before it finished.')))
      if (signal?.aborted) {
        cancel()
      }
    })
  } finally {
    signal?.removeEventListener('abort', cancel)
    if (signal?.aborted) {
      // Let the reader close its file before the thread is stopped.
      worker.postMessage('abort')
      let grace: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        exited,
        new Promise((resolve) => (grace = setTimeout(resolve, ABORT_GRACE_MS)))
      ])
      clearTimeout(grace)
    }
    await worker.terminate()
  }
}

function workerPath(): string {
  // The layout resolves a shared-chunk caller to the main bundle folder beside the entries.
  return resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
}
