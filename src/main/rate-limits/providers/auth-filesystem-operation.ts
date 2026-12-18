import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { stripWin32LongPathPrefix } from '../../../shared/file-access/windows-path-access'
import { PromiseSettlementWaiters } from '../../../shared/concurrency/promise-settlement-waiters'

type WslAuthLane = {
  limit: number
  activeDistros: Set<string>
  queue: QueuedWslOperation<unknown>[]
}

function createWslAuthLane(limit: number): WslAuthLane {
  return { limit, activeDistros: new Set(), queue: [] }
}

// Keep one Pi UNC read separate from the two slots used by existing auth providers.
const wslAuthLanes = { default: createWslAuthLane(2), pi: createWslAuthLane(1) }

type QueuedWslOperation<T> = {
  distroKey: string
  neededSignal: AbortSignal
  operation: () => Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
  onAbort: () => void
  state: 'queued' | 'running' | 'settled'
}

function getAbortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new Error('Auth filesystem operation aborted')
}

function finishWslOperation<T>(
  lane: WslAuthLane,
  task: QueuedWslOperation<T>,
  settle: () => void
): void {
  if (task.state !== 'running') {
    return
  }
  task.state = 'settled'
  lane.activeDistros.delete(task.distroKey)
  settle()
  pumpWslOperations(lane)
}

function pumpWslOperations(lane: WslAuthLane): void {
  while (lane.activeDistros.size < lane.limit) {
    const nextIndex = lane.queue.findIndex((task) => !lane.activeDistros.has(task.distroKey))
    if (nextIndex === -1) {
      return
    }
    const task = lane.queue.splice(nextIndex, 1)[0]
    if (!task || task.state !== 'queued') {
      continue
    }
    task.neededSignal.removeEventListener('abort', task.onAbort)
    if (task.neededSignal.aborted) {
      task.state = 'settled'
      task.reject(getAbortReason(task.neededSignal))
      continue
    }
    task.state = 'running'
    lane.activeDistros.add(task.distroKey)
    void Promise.resolve()
      .then(() => {
        if (task.neededSignal.aborted) {
          throw getAbortReason(task.neededSignal)
        }
        return task.operation()
      })
      .then(
        (value) => finishWslOperation(lane, task, () => task.resolve(value)),
        (error: unknown) => finishWslOperation(lane, task, () => task.reject(error))
      )
  }
}

function scheduleWslAuthFilesystemOperation<T>(
  lane: WslAuthLane,
  distroKey: string,
  neededSignal: AbortSignal,
  operation: () => Promise<T>
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const task: QueuedWslOperation<T> = {
      distroKey,
      neededSignal,
      operation,
      resolve,
      reject,
      state: 'queued',
      onAbort: () => {
        if (task.state !== 'queued') {
          return
        }
        task.state = 'settled'
        const index = lane.queue.indexOf(task as QueuedWslOperation<unknown>)
        if (index !== -1) {
          lane.queue.splice(index, 1)
        }
        reject(getAbortReason(neededSignal))
        pumpWslOperations(lane)
      }
    }
    neededSignal.addEventListener('abort', task.onAbort, { once: true })
    lane.queue.push(task as QueuedWslOperation<unknown>)
    queueMicrotask(() => pumpWslOperations(lane))
  })
}

function scheduleAuthFilesystemOperation<T>(
  lane: WslAuthLane,
  authPath: string,
  neededSignal: AbortSignal,
  operation: () => Promise<T>
): Promise<T> {
  const wslInfo = parseWslUncPath(stripWin32LongPathPrefix(authPath))
  if (!wslInfo) {
    return Promise.resolve().then(() => {
      if (neededSignal.aborted) {
        throw getAbortReason(neededSignal)
      }
      return operation()
    })
  }
  // Share normalized distro lanes so disconnected UNC reads cannot consume the whole libuv fs pool; local auth stays unqueued.
  return scheduleWslAuthFilesystemOperation(
    lane,
    wslInfo.distro.trim().toLowerCase(),
    neededSignal,
    operation
  )
}

export type SharedAuthFilesystemOperation<T> = {
  result: Promise<T>
  readonly cancelledBeforeStart: boolean
  wait: (signal?: AbortSignal, timeoutMs?: number) => Promise<T>
}

/** Share each raw auth-path operation; WSL distro serialization bounds stuck UNC requests in the libuv fs pool. */
export function createAuthFilesystemOperation<T>(
  authPath: string,
  operation: () => Promise<T>,
  lane: keyof typeof wslAuthLanes = 'default'
): SharedAuthFilesystemOperation<T> {
  const admission = new AbortController()
  const waiters = new Set<symbol>()
  let started = false
  let settled = false
  const result = scheduleAuthFilesystemOperation(
    wslAuthLanes[lane],
    authPath,
    admission.signal,
    () => {
      started = true
      return operation()
    }
  )
  const settlementWaiters = new PromiseSettlementWaiters(result, () => {
    settled = true
  })
  const cancelQueuedRead = (signal?: AbortSignal): void => {
    if (!started && !settled && waiters.size === 0) {
      admission.abort(getAbortReason(signal))
    }
  }

  return {
    result,
    get cancelledBeforeStart() {
      return admission.signal.aborted
    },
    wait(signal, timeoutMs) {
      if (signal?.aborted) {
        cancelQueuedRead(signal)
        return Promise.reject(getAbortReason(signal))
      }

      const waiter = Symbol('auth-filesystem-waiter')
      waiters.add(waiter)
      return settlementWaiters
        .wait({
          signal,
          timeoutMs,
          abortInMicrotask: true,
          createAbortError: () => getAbortReason(signal)
        })
        .finally(() => {
          waiters.delete(waiter)
          cancelQueuedRead(signal)
        })
    }
  }
}
