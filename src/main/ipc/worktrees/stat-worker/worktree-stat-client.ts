import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import type { WorkerThreadFactory } from '../../../worker-threads/worker-thread-transport'
import type {
  WorktreeStatQuery,
  WorktreeStatRequest,
  WorktreeStatResponse,
  WorktreeStatResult
} from './worktree-stat-protocol'

const WORKTREE_STAT_TIMEOUT_MS = 30_000
export const WORKTREE_STAT_RETRY_MS = 2_000

type StatQueue = WorkerThreadRequestQueue<WorktreeStatRequest, WorktreeStatResponse>
let queues: { bulk: StatQueue; metadata: StatQueue } | undefined

function createQueue(factory: WorkerThreadFactory): StatQueue {
  return new WorkerThreadRequestQueue({
    factory,
    idleTeardownMs: 10 * 60_000,
    maxConsecutiveDeaths: 3,
    queueCap: { maxQueuedCalls: 2048, describeFull: () => 'Worktree stat queue is full' },
    createUnavailableError: (message) => new Error(`Worktree stat worker unavailable: ${message}`),
    describeTimeout: (milliseconds) => `Worktree stat worker timed out after ${milliseconds}ms`,
    describeExit: (code) => `Worktree stat worker exited with code ${code}`,
    describeCrashLoop: (error) => `Worktree stat worker crashed repeatedly: ${error}`,
    onUnavailable: (error) => console.warn('[worktree-stat] Worker unavailable:', error),
    awaitRetirement: true
  })
}

export function installWorktreeStatWorker(factory: WorkerThreadFactory): void {
  queues = { bulk: createQueue(factory), metadata: createQueue(factory) }
}

export async function readWorktreeStats(
  query: WorktreeStatQuery,
  signal?: AbortSignal
): Promise<WorktreeStatResult> {
  if (!queues) {
    // Node hosts and test callers have no Electron utility host installed.
    const { runWorktreeStatQuery } = await import('./worktree-stat-queries')
    return runWorktreeStatQuery(query)
  }
  // A slow repository tree or folder must not hold up unrelated shallow metadata reads.
  const queue =
    query.type === 'git-common' || query.type === 'folder-markers' ? queues.bulk : queues.metadata
  // The caller keeps its last accepted snapshot, so a lost reply can be retried safely.
  const dispatch = () =>
    queue.dispatch((id) => ({ ...query, id }), WORKTREE_STAT_TIMEOUT_MS, signal, undefined, true)
  const response = await dispatch().catch(dispatch)
  if (!response.ok) {
    throw new Error(response.error)
  }
  return response.result
}
