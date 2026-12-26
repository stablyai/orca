import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import type {
  CodexAccountCopiesRequest,
  CodexAccountCopiesResponse
} from './codex-account-copies-worker-protocol'
import type { VolumeVerdict } from '../../../filesystem/local-volume-check'

const WORKER_FILENAME = 'codex-account-copies-worker-entry.js'
const STOP_WAIT_MS = 10_000

export type CodexAccountCopiesWorker = {
  call(request: CodexAccountCopiesRequest): Promise<CodexAccountCopiesResponse>
  /** Ends the worker, waiting a bounded time: for when nothing it does can still matter. */
  stop(): Promise<void>
}

export function startCodexAccountCopiesWorker(): CodexAccountCopiesWorker {
  const worker: Worker = spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME),
    { name: 'orca-codex-account-copies' }
  )
  let failure: Error | null = null
  let pending: ((response: CodexAccountCopiesResponse) => void) | null = null
  const fail = (error: Error): void => {
    failure ??= error
    pending?.({ ok: false, message: failure.message })
    pending = null
  }
  worker.on('message', (response: CodexAccountCopiesResponse) => {
    pending?.(response)
    pending = null
  })
  worker.on('error', (error) => fail(error instanceof Error ? error : new Error(String(error))))
  worker.on('exit', (code) => fail(new Error(`Codex account copies worker exited (${code})`)))
  return {
    call: (request) =>
      failure
        ? Promise.resolve({ ok: false, message: failure.message })
        : new Promise((resolve) => {
            pending = resolve
            worker.postMessage(request)
          }),
    stop: async () => {
      fail(new Error('Codex account copies cleanup stopped'))
      // A worker stuck in a read on a hung mount never exits; a pass must not wait on it.
      await withTimeoutResult(worker.terminate(), STOP_WAIT_MS)
    }
  }
}

/** Kills each child whose PID the worker put in `slots` (lock helper, volume probes). */
export function killRecordedChildren(slots: Int32Array): void {
  for (let index = 0; index < slots.length; index += 1) {
    const pid = Atomics.load(slots, index)
    if (pid > 0) {
      try {
        process.kill(pid)
      } catch {
        // Already gone.
      }
    }
  }
}

/**
 * The worst verdict for the volumes `paths` live on, probed on the worker (never on main); null
 * when the run must stop. A stopped or stuck worker can't time its probes out, so they go here.
 */
export async function volumeVerdict(
  worker: CodexAccountCopiesWorker,
  paths: string[],
  settle: <T>(work: Promise<T>) => Promise<{ value: T } | null>
): Promise<{ verdict: VolumeVerdict | null } | null> {
  const probes = new Int32Array(new SharedArrayBuffer(4 * 4))
  const answer = await settle(worker.call({ op: 'volume', paths, probes }))
  const verdict = answer?.value.ok && answer.value.op === 'volume' ? answer.value.verdict : null
  if (verdict === null) {
    killRecordedChildren(probes)
  }
  return answer && { verdict }
}

/**
 * Ends the worker without waiting for its thread to exit (one stuck in a read on a hung mount
 * never does). Only while a move holds Codex's lock does this wait, bounded, for the run: the
 * stop answers the move at once, and the run then kills its lock helper.
 */
export async function stopCopiesWorker(
  worker: CodexAccountCopiesWorker | null,
  holding: Promise<unknown> | null,
  waitMs: number
): Promise<void> {
  void worker?.stop().catch(() => {})
  if (holding) {
    await withTimeoutResult(holding, waitMs)
  }
}
