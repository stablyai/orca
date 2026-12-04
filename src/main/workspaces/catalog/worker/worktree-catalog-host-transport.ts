import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { unrefTimer } from '../../../../shared/timers/unref-timer'
import {
  UTILITY_WORKER_HOST_PAUSED,
  type HostedWorkerThread
} from '../../../utility-worker-host/utility-worker-host-protocol'
import {
  MAX_CACHED_IMPORTED_PATH_REPOS,
  setBoundedLruEntry,
  type BuildDetectedGitWorktreesRequest,
  type BuildDetectedGitWorktreesResult,
  type ImportedExternalWorktreePathsSync
} from './worktree-catalog-worker-protocol'

type WorktreeCatalogWorkerSpawner = () => HostedWorkerThread
type WorkerInput = Omit<BuildDetectedGitWorktreesRequest, 'type' | 'reqId' | 'importedPaths'> & {
  importedExternalWorktreePaths?: readonly string[]
}

const REQUEST_TIMEOUT_MS = 15_000
const IDLE_RETIRE_MS = 15_000
const EXIT_WINDOW_MS = 60_000
const MAX_UNEXPECTED_EXITS = 5
const DEGRADED_COOLDOWN_MS = 5 * 60_000

type PendingRequest = {
  resolve: (response: BuildDetectedGitWorktreesResult) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  cacheKey: string
}

let spawner: WorktreeCatalogWorkerSpawner | null = null
let worker: HostedWorkerThread | null = null
let nextReqId = 0
let nextImportsRev = 0
let idleTimer: ReturnType<typeof setTimeout> | null = null
let shuttingDown = false
let degradedUntilMs = 0
let unexpectedExits: number[] = []

const pending = new Map<number, PendingRequest>()
const retiringWorkers = new WeakSet<HostedWorkerThread>()
const importsRevByArray = new WeakMap<readonly string[], number>()
const syncedImportsByKey = new Map<string, number>()

function clearIdle(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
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
  syncedImportsByKey.clear()
  if (!unexpected) {
    retiringWorkers.add(instance)
  }
  if (error) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    pending.clear()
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
    if (
      'type' in raw &&
      raw.type === 'listing:buildDetectedGitResult' &&
      'rows' in raw &&
      Array.isArray(raw.rows) &&
      'collapsedDuplicates' in raw &&
      typeof raw.collapsedDuplicates === 'boolean'
    ) {
      entry.resolve({
        type: 'listing:buildDetectedGitResult',
        reqId: raw.reqId,
        rows: raw.rows,
        collapsedDuplicates: raw.collapsedDuplicates
      })
    } else if ('type' in raw && raw.type === 'listing:buildDetectedGitError' && 'message' in raw) {
      if ('code' in raw && raw.code === 'IMPORTED_PATHS_CACHE_MISS') {
        syncedImportsByKey.delete(entry.cacheKey)
      }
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

export function setWorktreeCatalogWorkerSpawner(next: WorktreeCatalogWorkerSpawner | null): void {
  const previous = worker
  spawner = next
  shuttingDown = false
  degradedUntilMs = 0
  unexpectedExits = []
  syncedImportsByKey.clear()
  if (previous) {
    dropWorker(previous, new Error('Worktree catalog worker spawner replaced'), false)
  }
}

export function shutdownWorktreeCatalogWorkerTransport(): void {
  shuttingDown = true
  if (worker) {
    dropWorker(worker, new Error('Worktree catalog worker shutting down'), false)
  }
}

export function isWorktreeCatalogHostAvailable(): boolean {
  return spawner !== null && !shuttingDown && Date.now() >= degradedUntilMs
}

export function hasLiveWorktreeCatalogWorker(): boolean {
  return worker !== null
}

export function requestDetectedGitWorktreesFromWorker(
  input: WorkerInput
): Promise<BuildDetectedGitWorktreesResult> {
  if (!isWorktreeCatalogHostAvailable() || !spawner) {
    return Promise.reject(new Error('Worktree catalog utility host unavailable'))
  }
  clearIdle()
  let target = worker
  if (target === null) {
    try {
      target = spawner()
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === UTILITY_WORKER_HOST_PAUSED) {
        spawner = null
      }
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    target.unref()
    worker = target
    syncedImportsByKey.clear()
    const bound = target
    bound.on('message', (m: unknown, r?: () => void) => handleMessage(bound, m, r))
    bound.on('error', (e: unknown) =>
      dropWorker(bound, e instanceof Error ? e : new Error(String(e)), true)
    )
    bound.on('exit', (c: number) =>
      dropWorker(bound, new Error(`Worktree catalog worker exited (${c})`), true)
    )
  }
  const { repo, settings, gitWorktrees, metaFlagsById } = input
  const paths = input.importedExternalWorktreePaths
  const cacheKey = `${getRepoExecutionHostId(repo)}\u0000${repo.id}`
  let revision: number | null = null
  let importedPaths: ImportedExternalWorktreePathsSync = { kind: 'empty', cacheKey }
  if (paths && paths.length > 0) {
    revision = importsRevByArray.get(paths) ?? ++nextImportsRev
    importsRevByArray.set(paths, revision)
    importedPaths =
      syncedImportsByKey.get(cacheKey) === revision
        ? { kind: 'cached', cacheKey, revision }
        : { kind: 'replace', cacheKey, revision, paths }
  }
  const reqId = ++nextReqId
  const boundTarget = target
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pending.delete(reqId)) {
        return
      }
      const err = new Error('Worktree catalog worker request timed out')
      reject(err)
      dropWorker(boundTarget, err, true)
    }, REQUEST_TIMEOUT_MS)
    unrefTimer(timer)
    pending.set(reqId, { resolve, reject, timer, cacheKey })
    try {
      boundTarget.postMessage({
        type: 'listing:buildDetectedGit',
        reqId,
        repo,
        settings,
        gitWorktrees,
        metaFlagsById,
        importedPaths
      })
      if (revision === null) {
        syncedImportsByKey.delete(cacheKey)
      } else {
        setBoundedLruEntry(syncedImportsByKey, cacheKey, revision, MAX_CACHED_IMPORTED_PATH_REPOS)
      }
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
