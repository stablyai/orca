import { unrefTimer } from '../../../../shared/timers/unref-timer'
import {
  UTILITY_WORKER_HOST_PAUSED,
  type HostedWorkerThread
} from '../../../utility-worker-host/utility-worker-host-protocol'
import type {
  BuildDetectedGitWorktreesRequest,
  BuildDetectedGitWorktreesResult
} from './worktree-catalog-worker-protocol'

export type WorktreeCatalogWorkerSpawner = () => HostedWorkerThread

const REQUEST_TIMEOUT_MS = 15_000
const IDLE_RETIRE_MS = 15_000
const EXIT_WINDOW_MS = 60_000
const MAX_UNEXPECTED_EXITS = 5
const DEGRADED_COOLDOWN_MS = 5 * 60_000

type PendingRequest = {
  resolve: (response: BuildDetectedGitWorktreesResult) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

let spawner: WorktreeCatalogWorkerSpawner | null = null
let worker: HostedWorkerThread | null = null
let nextReqId = 0
let idleTimer: ReturnType<typeof setTimeout> | null = null
let shuttingDown = false
let degradedUntilMs = 0
let unexpectedExits: number[] = []

const pending = new Map<number, PendingRequest>()
const retiringWorkers = new WeakSet<HostedWorkerThread>()

function clearIdle(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

function rejectPending(error: Error): void {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer)
    entry.reject(error)
  }
  pending.clear()
}

function armIdleRetire(): void {
  if (idleTimer !== null || worker === null || pending.size > 0) {
    return
  }
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (worker !== null && pending.size === 0) {
      dropWorker(worker, null, false)
    }
  }, IDLE_RETIRE_MS)
  unrefTimer(idleTimer)
}

function dropWorker(instance: HostedWorkerThread, error: Error | null, unexpected: boolean): void {
  if (worker !== instance) {
    return
  }
  worker = null
  clearIdle()
  if (!unexpected) {
    retiringWorkers.add(instance)
  }
  if (error) {
    rejectPending(error)
  }
  if (unexpected && !retiringWorkers.has(instance) && !shuttingDown) {
    const now = Date.now()
    unexpectedExits = unexpectedExits.filter((ts) => ts >= now - EXIT_WINDOW_MS)
    unexpectedExits.push(now)
    if (unexpectedExits.length >= MAX_UNEXPECTED_EXITS) {
      degradedUntilMs = now + DEGRADED_COOLDOWN_MS
      unexpectedExits = []
    }
  }
  void instance.terminate().catch(() => {})
}

function isDetectedGitResult(value: unknown): value is BuildDetectedGitWorktreesResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'listing:buildDetectedGitResult' &&
    'reqId' in value &&
    typeof value.reqId === 'number' &&
    'detected' in value &&
    Array.isArray(value.detected) &&
    'backfillNeededIds' in value &&
    Array.isArray(value.backfillNeededIds)
  )
}

function handleMessage(instance: HostedWorkerThread, raw: unknown, release?: () => void): void {
  try {
    if (
      worker !== instance ||
      typeof raw !== 'object' ||
      raw === null ||
      !('reqId' in raw) ||
      typeof raw.reqId !== 'number'
    ) {
      return
    }
    const entry = pending.get(raw.reqId)
    if (!entry) {
      return
    }
    pending.delete(raw.reqId)
    clearTimeout(entry.timer)
    if (isDetectedGitResult(raw)) {
      entry.resolve(raw)
    } else if ('type' in raw && raw.type === 'listing:buildDetectedGitError' && 'message' in raw) {
      entry.reject(new Error(String(raw.message)))
    } else {
      entry.reject(new Error('Unexpected worktree catalog worker response'))
    }
    if (pending.size === 0) {
      armIdleRetire()
    }
  } finally {
    release?.()
  }
}

function ensureWorker(): HostedWorkerThread {
  if (worker !== null) {
    return worker
  }
  if (!spawner) {
    throw new Error('Worktree catalog utility host is not installed')
  }
  const instance = spawner()
  instance.unref()
  worker = instance
  instance.on('message', (msg: unknown, release?: () => void) =>
    handleMessage(instance, msg, release)
  )
  instance.on('error', (err: unknown) =>
    dropWorker(instance, err instanceof Error ? err : new Error(String(err)), true)
  )
  instance.on('exit', (code: number) =>
    dropWorker(instance, new Error(`Worktree catalog worker exited (${code})`), true)
  )
  return instance
}

export function setWorktreeCatalogWorkerSpawner(next: WorktreeCatalogWorkerSpawner | null): void {
  const previous = worker
  spawner = next
  shuttingDown = false
  degradedUntilMs = 0
  unexpectedExits = []
  if (previous) {
    dropWorker(previous, new Error('Worktree catalog worker spawner replaced'), false)
  }
}

export function shutdownWorktreeCatalogWorkerTransport(): void {
  shuttingDown = true
  if (worker) {
    dropWorker(worker, new Error('Worktree catalog worker shutting down'), false)
  } else {
    clearIdle()
    rejectPending(new Error('Worktree catalog worker shutting down'))
  }
}

export function isWorktreeCatalogHostAvailable(): boolean {
  return spawner !== null && !shuttingDown && Date.now() >= degradedUntilMs
}

export function hasLiveWorktreeCatalogWorker(): boolean {
  return worker !== null
}

export function requestDetectedGitWorktreesFromWorker(
  payload: Omit<BuildDetectedGitWorktreesRequest, 'type' | 'reqId'>
): Promise<BuildDetectedGitWorktreesResult> {
  if (!isWorktreeCatalogHostAvailable()) {
    return Promise.reject(new Error('Worktree catalog utility host unavailable'))
  }
  clearIdle()
  let instance: HostedWorkerThread
  try {
    instance = ensureWorker()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === UTILITY_WORKER_HOST_PAUSED) {
      spawner = null
    }
    return Promise.reject(error instanceof Error ? error : new Error(String(error)))
  }
  const reqId = ++nextReqId
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pending.delete(reqId)) {
        return
      }
      const timeoutError = new Error('Worktree catalog worker request timed out')
      reject(timeoutError)
      dropWorker(instance, timeoutError, true)
    }, REQUEST_TIMEOUT_MS)
    unrefTimer(timer)
    pending.set(reqId, { resolve, reject, timer })
    try {
      instance.postMessage({ type: 'listing:buildDetectedGit', reqId, ...payload })
    } catch (error) {
      pending.delete(reqId)
      clearTimeout(timer)
      if (pending.size === 0) {
        armIdleRetire()
      }
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}
