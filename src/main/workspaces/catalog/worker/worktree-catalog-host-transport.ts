import type { trySidecarCatalog } from './worktree-catalog-sidecar'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { unrefTimer } from '../../../../shared/timers/unref-timer'
import {
  UTILITY_WORKER_HOST_PAUSED,
  type HostedWorkerThread
} from '../../../utility-worker-host/utility-worker-host-protocol'
import {
  MAX_CACHED_IMPORTED_PATH_REPOS,
  setBoundedLruEntry,
  type WorktreeCatalogInput,
  type BuildDetectedGitWorktreesResult,
  type ImportedExternalWorktreePathsSync
} from './worktree-catalog-worker-protocol'

type WorktreeCatalogWorkerSpawner = () => HostedWorkerThread

const LIMIT_MS = { timeout: 15_000, idle: 15_000, exitWindow: 60_000, cooldown: 5 * 60_000 }
const MAX_UNEXPECTED_EXITS = 5
type PendingRequest = {
  resolve: (response: BuildDetectedGitWorktreesResult) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  cacheKey: string
}
type CatalogWorker = {
  thread: HostedWorkerThread
  pending: Map<number, PendingRequest>
  syncedImportsByKey: Map<string, number>
}
let sidecar: { request: typeof trySidecarCatalog; stop: AbortController } | undefined
let spawner: WorktreeCatalogWorkerSpawner | null = null
let worker: CatalogWorker | null = null
let nextReqId = 0
let nextImportsRev = 0
let idleTimer: ReturnType<typeof setTimeout> | null = null
let shuttingDown = false
let degradedUntilMs = 0
let unexpectedExits: number[] = []
const liveWorkers = new Set<CatalogWorker>()
const importsRevByArray = new WeakMap<readonly string[], number>()
const toError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)))

function clearIdle(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}
function retireWhenIdle(instance: CatalogWorker): void {
  if (instance.pending.size > 0) {
    return
  }
  if (worker !== instance) {
    dropWorker(instance, null, false)
    return
  }
  if (idleTimer !== null) {
    return
  }
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (instance.pending.size === 0) {
      dropWorker(instance, null, false)
    }
  }, LIMIT_MS.idle)
  unrefTimer(idleTimer)
}

function dropWorker(instance: CatalogWorker, error: Error | null, unexpected: boolean): void {
  if (!liveWorkers.delete(instance)) {
    return
  }
  const wasActive = worker === instance
  if (wasActive) {
    worker = null
    clearIdle()
  }
  const { pending } = instance
  if (error) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    pending.clear()
  }
  if (wasActive && unexpected && !shuttingDown) {
    const now = Date.now()
    unexpectedExits = unexpectedExits.filter((ts) => ts >= now - LIMIT_MS.exitWindow)
    unexpectedExits.push(now)
    if (unexpectedExits.length >= MAX_UNEXPECTED_EXITS) {
      degradedUntilMs = now + LIMIT_MS.cooldown
      unexpectedExits = []
    }
  }
  void instance.thread.terminate().catch(() => {})
}

function handleMessage(instance: CatalogWorker, raw: unknown, release?: () => void): void {
  try {
    const isMsg = typeof raw === 'object' && raw !== null && 'reqId' in raw
    if (!isMsg || typeof raw.reqId !== 'number') {
      return
    }
    const { pending, syncedImportsByKey } = instance
    const entry = pending.get(raw.reqId)
    if (!entry) {
      return
    }
    pending.delete(raw.reqId)
    clearTimeout(entry.timer)
    const type = 'type' in raw ? raw.type : undefined
    if (
      type === 'listing:buildDetectedGitResult' &&
      'rows' in raw &&
      Array.isArray(raw.rows) &&
      'collapsedDuplicates' in raw &&
      typeof raw.collapsedDuplicates === 'boolean'
    ) {
      const { reqId, rows, collapsedDuplicates } = raw
      entry.resolve({ type, reqId, rows, collapsedDuplicates })
    } else if (type === 'listing:buildDetectedGitError' && 'message' in raw) {
      if ('code' in raw && raw.code === 'IMPORTED_PATHS_CACHE_MISS') {
        syncedImportsByKey.delete(entry.cacheKey)
      }
      entry.reject(new Error(String(raw.message)))
    } else {
      entry.reject(new Error('Unexpected worktree catalog worker response'))
    }
    retireWhenIdle(instance)
  } finally {
    release?.()
  }
}

export function setWorktreeCatalogWorkerSpawner(
  next: WorktreeCatalogWorkerSpawner | null,
  request?: typeof trySidecarCatalog
): void {
  sidecar?.stop.abort()
  sidecar = request ? { request, stop: new AbortController() } : undefined
  spawner = next
  shuttingDown = false
  degradedUntilMs = 0
  unexpectedExits = []
  for (const previous of liveWorkers) {
    dropWorker(previous, new Error('Worktree catalog worker spawner replaced'), false)
  }
}

export function retireWorktreeCatalogWorker(thread: HostedWorkerThread): void {
  const retiring = worker
  if (retiring?.thread !== thread) {
    return
  }
  // Let in-flight listings finish off main while the next request spawns a replacement.
  worker = null
  clearIdle()
  retireWhenIdle(retiring)
}

export function shutdownWorktreeCatalogWorkerTransport(): void {
  sidecar?.stop.abort()
  shuttingDown = true
  for (const instance of liveWorkers) {
    dropWorker(instance, new Error('Worktree catalog worker shutting down'), false)
  }
}
export const isWorktreeCatalogHostAvailable = (): boolean =>
  spawner !== null && !shuttingDown && Date.now() >= degradedUntilMs
export const hasLiveWorktreeCatalogWorker = (): boolean => worker !== null

export async function requestDetectedGitWorktrees(
  input: WorktreeCatalogInput
): Promise<Pick<BuildDetectedGitWorktreesResult, 'rows' | 'collapsedDuplicates'>> {
  if (sidecar && isWorktreeCatalogHostAvailable()) {
    const { request, stop } = sidecar
    try {
      const pending = request(input, stop.signal)
      if (pending) {
        const rows = await pending
        stop.signal.throwIfAborted()
        if (rows) {
          return { rows, collapsedDuplicates: false }
        }
      }
    } catch {
      // A failed projection may still run on the host unless its owner has shut down.
      stop.signal.throwIfAborted()
    }
  }
  return requestDetectedGitWorktreesFromWorker(input)
}

export function requestDetectedGitWorktreesFromWorker(
  input: WorktreeCatalogInput
): Promise<BuildDetectedGitWorktreesResult> {
  if (!isWorktreeCatalogHostAvailable() || !spawner) {
    return Promise.reject(new Error('Worktree catalog utility host unavailable'))
  }
  clearIdle()
  let target = worker
  if (target === null) {
    let thread: HostedWorkerThread
    try {
      thread = spawner()
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === UTILITY_WORKER_HOST_PAUSED) {
        spawner = null
      }
      return Promise.reject(toError(error))
    }
    thread.unref()
    const bound: CatalogWorker = { thread, pending: new Map(), syncedImportsByKey: new Map() }
    target = bound
    worker = target
    liveWorkers.add(bound)
    thread.on('message', (m: unknown, r?: () => void) => handleMessage(bound, m, r))
    thread.on('error', (e: unknown) => dropWorker(bound, toError(e), true))
    thread.on('exit', (c: number) =>
      dropWorker(bound, new Error(`Worktree catalog worker exited (${c})`), true)
    )
  }
  const { pending, syncedImportsByKey } = target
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
    }, LIMIT_MS.timeout)
    unrefTimer(timer)
    pending.set(reqId, { resolve, reject, timer, cacheKey })
    try {
      boundTarget.thread.postMessage({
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
      retireWhenIdle(boundTarget)
      reject(toError(error))
    }
  })
}
