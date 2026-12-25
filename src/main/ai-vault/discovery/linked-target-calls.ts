import { sharedPromiseSettlementWaiters } from '../../../shared/concurrency/promise-settlement-waiters'

// Keeps an unreachable network mount from stalling a scan. The filesystem call itself cannot be
// cancelled and may keep running after callers stop waiting.
export const LINKED_SESSION_FOLDER_TIMEOUT_MS = 5_000

// A call on a dead mount holds one of libuv's threadpool threads (4 by default) until the mount
// answers, and every async fs, zlib, crypto and DNS call in the process shares that pool. So at most
// this many calls on link targets run at once per process. The rest queue, and each caller is still
// bounded by its own deadline. Two, not one, so one dead mount leaves a slot for healthy links.
const MAX_TARGET_CALLS = 2
// Running calls by start time. One past its deadline is stuck on a mount that is not answering.
const runningTargetCalls = new Set<{ startedAt: number }>()
type QueuedTargetCall = {
  run: () => void
  drop: () => void
  queuedAt: number
  signal?: AbortSignal
}
const queuedTargetCalls: QueuedTargetCall[] = []

export function callTarget<T>(call: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = (): void => {
      const running = { startedAt: performance.now() }
      runningTargetCalls.add(running)
      void call()
        .then(resolve, reject)
        .finally(() => {
          runningTargetCalls.delete(running)
          startNextTargetCall()
        })
    }
    if (runningTargetCalls.size < MAX_TARGET_CALLS) {
      run()
    } else {
      const drop = (): void =>
        reject(
          Object.assign(new Error('Linked folder call expired in the queue'), { code: 'ETIMEDOUT' })
        )
      const queued: QueuedTargetCall = { run, drop, queuedAt: performance.now(), signal }
      queuedTargetCalls.push(queued)
      // A caller that gives up leaves the queue now instead of taking a slot later.
      signal?.addEventListener(
        'abort',
        () => {
          const index = queuedTargetCalls.indexOf(queued)
          if (index !== -1) {
            queuedTargetCalls.splice(index, 1)
            reject(signal.reason)
          }
        },
        { once: true }
      )
    }
  })
}

// A queued call whose callers stopped waiting is dropped, not started late on a mount that may still
// be dead. Like a new probe, none starts while another call is stuck past its deadline.
function startNextTargetCall(): void {
  const expired = performance.now() - LINKED_SESSION_FOLDER_TIMEOUT_MS
  for (let next = queuedTargetCalls.shift(); next; next = queuedTargetCalls.shift()) {
    if (next.queuedAt > expired && !next.signal?.aborted && !hasStalledTargetCall()) {
      next.run()
      return
    }
    next.drop()
  }
}

export function hasStalledTargetCall(): boolean {
  const deadline = performance.now() - LINKED_SESSION_FOLDER_TIMEOUT_MS
  for (const { startedAt } of runningTargetCalls) {
    if (startedAt <= deadline) {
      return true
    }
  }
  return false
}

/** Runs a call on a linked folder's target under the link probes' cap and 5s deadline. */
export function callLinkedTarget<T>(
  path: string,
  call: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason)
  }
  if (hasStalledTargetCall()) {
    return Promise.reject(
      unansweredError(path, 'was not read while another linked folder is not responding')
    )
  }
  return waitBounded(callTarget(call, signal), LINKED_SESSION_FOLDER_TIMEOUT_MS, signal, () =>
    timedOut(path)
  )
}

export function waitBounded<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
  createTimeoutError?: () => Error
): Promise<T> {
  return sharedPromiseSettlementWaiters(promise).wait({ signal, timeoutMs, createTimeoutError })
}

export function timedOut(linkPath: string): Error {
  return unansweredError(
    linkPath,
    `did not respond within ${LINKED_SESSION_FOLDER_TIMEOUT_MS / 1000}s`
  )
}

export function unansweredError(linkPath: string, reason: string): Error {
  return Object.assign(new Error(`Linked folder ${linkPath} ${reason}`), { code: 'ETIMEDOUT' })
}
