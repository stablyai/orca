import { spawnWorkerThread } from '../../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../../../worker-threads/worker-thread-request-queue'
import { OrchestrationError } from '../../orchestration-error'
import type { RunRow } from '../orchestration-records'
import type { showCheckpoint, saveCheckpoint, checkpointHistory } from './run-checkpoint'

type Commands = {
  show: typeof showCheckpoint
  history: typeof checkpointHistory
  set: typeof saveCheckpoint
}
export type HandoffRequest = {
  id: number
  path: string
  run: Pick<RunRow, 'id' | 'consumer_generation'>
} & ({ op: 'show' | 'history' } | { op: 'set'; input: Parameters<typeof saveCheckpoint>[2] })
export type HandoffResponse = { id: number } & (
  | { ok: true; value: ReturnType<Commands[keyof Commands]> }
  | { ok: false; code: string; message: string; data?: unknown }
)

function createQueue() {
  return new WorkerThreadRequestQueue<HandoffRequest, HandoffResponse>({
    factory: () =>
      spawnWorkerThread(
        resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), 'run-handoff-entry.js'),
        { name: 'orca-run-handoff' }
      ),
    idleTeardownMs: 10000,
    maxConsecutiveDeaths: 2,
    queueCap: { maxQueuedCalls: 32, describeFull: () => 'Too many pending handoffs' },
    awaitRetirement: true,
    deadlineIncludesQueue: true,
    createUnavailableError: (message) => new Error(message),
    describeTimeout: (ms) => `Handoff timed out after ${ms}ms`,
    describeExit: (code) => `Handoff worker exited with code ${code}`,
    describeCrashLoop: (last) => `Handoff worker failed repeatedly: ${last}`,
    onUnavailable: (error) => console.error('[orchestration] handoff worker unavailable', error)
  })
}
let queue: ReturnType<typeof createQueue> | undefined

export async function requestHandoff<K extends keyof Commands>(
  path: string,
  run: HandoffRequest['run'],
  op: K,
  ...args: K extends 'set' ? [Parameters<typeof saveCheckpoint>[2]] : []
): Promise<ReturnType<Commands[K]>> {
  if (!path || path === ':memory:') {
    throw new OrchestrationError(
      'invalid_argument',
      'A durable handoff requires a file-backed Run.'
    )
  }
  const binding = { id: run.id, consumer_generation: run.consumer_generation }
  queue ??= createQueue()
  const response = await queue.dispatch((id) => {
    if (op === 'set') {
      const input = args[0]
      if (!input) {
        throw new Error('Missing handoff input')
      }
      return { id, path, run: binding, op, input }
    }
    return { id, path, run: binding, op }
  }, 8000)
  if (!response.ok) {
    throw new OrchestrationError(response.code, response.message, response.data)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each worker reply is matched to its request id and the operation determines the result.
  return response.value as ReturnType<Commands[K]>
}

export async function closeHandoffWorker(): Promise<void> {
  const current = queue
  queue = undefined
  current?.dispose()
  await current?.retired()
}
