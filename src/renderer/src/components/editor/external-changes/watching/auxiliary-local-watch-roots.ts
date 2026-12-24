import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'

export type WatchRootArgs = { worktreePath: string; connectionId: string | undefined }

/** 'deferred': main will install it when watcher capacity frees; 'failed': nothing is watching it. */
export type WatchRootStatus = 'pending' | 'watching' | 'deferred' | 'failed'

export function localWatchRoot(path: string): WatchRootArgs {
  return { worktreePath: path, connectionId: undefined }
}

// Why: main keeps one listener per renderer and root, so two workspace ids on one directory must share one watch.
export function getWatchRootKey(target: WatchRootArgs): string {
  return `${target.connectionId ?? 'local'}::${normalizeRuntimePathForComparison(target.worktreePath)}`
}

export function watchResultToStatus(result: unknown): WatchRootStatus {
  return result === 'unavailable' ? 'failed' : result === 'deferred' ? 'deferred' : 'watching'
}

// Renderer-wide coordination so auxiliary local explorer watches (e.g. bot managed folders)
// share main's single per-sender listener with useEditorExternalWatch without tearing it down.
const auxiliaryLocalWatches = new Map<string, { target: WatchRootArgs; count: number }>()
const pendingHandOversByKey = new Map<string, Set<(payload: FsChangedPayload) => void>>()

export function hasAuxiliaryLocalWatch(key: string): boolean {
  return auxiliaryLocalWatches.has(key)
}

/** Increments auxiliary ref-count; returns true when this is the first auxiliary consumer for `key`. */
export function retainAuxiliaryLocalWatch(key: string, target: WatchRootArgs): boolean {
  const existing = auxiliaryLocalWatches.get(key)
  if (existing) {
    existing.count += 1
    return false
  }
  auxiliaryLocalWatches.set(key, { target, count: 1 })
  return true
}

/** Decrements auxiliary ref-count; returns true when no auxiliary consumers remain for `key`. */
export function releaseAuxiliaryLocalWatch(key: string): boolean {
  const existing = auxiliaryLocalWatches.get(key)
  if (!existing || existing.count <= 1) {
    auxiliaryLocalWatches.delete(key)
    return true
  }
  existing.count -= 1
  return false
}

export function deferHandOverForWatchKey(
  key: string,
  onHandOver: (payload: FsChangedPayload) => void
): void {
  let existing = pendingHandOversByKey.get(key)
  if (!existing) {
    existing = new Set()
    pendingHandOversByKey.set(key, existing)
  }
  existing.add(onHandOver)
}

export function unwatchAndDeliverHandOvers(
  target: WatchRootArgs,
  key: string,
  immediateHandOver?: (payload: FsChangedPayload) => void
): void {
  const deferred = pendingHandOversByKey.get(key)
  if (deferred) {
    pendingHandOversByKey.delete(key)
  }
  const callbacks = new Set<(payload: FsChangedPayload) => void>(deferred)
  if (immediateHandOver) {
    callbacks.add(immediateHandOver)
  }
  void window.api.fs
    .unwatchWorktree({
      ...target,
      ...(callbacks.size > 0 ? { handOver: true } : {})
    })
    .then(
      (undelivered) => {
        if (!undelivered) {
          return
        }
        for (const callback of callbacks) {
          callback(undelivered)
        }
      },
      // Why: a failed unwatch has nothing to hand over.
      () => undefined
    )
}

/** Re-requests auxiliary-only local watch roots after a backend restart, skipping roots owned by editors. */
export function reacquireAuxiliaryLocalWatchRoots(
  isHeldByEditor: (key: string) => boolean,
  onError: (worktreePath: string, error: unknown) => void,
  onSettled: (worktreePath: string, status: WatchRootStatus) => void
): void {
  for (const [key, aux] of auxiliaryLocalWatches.entries()) {
    if (isHeldByEditor(key)) {
      continue
    }
    void window.api.fs.watchWorktree(aux.target).then(
      (result) => {
        if (!auxiliaryLocalWatches.has(key) || isHeldByEditor(key)) {
          return
        }
        onSettled(aux.target.worktreePath, watchResultToStatus(result))
      },
      (error: unknown) => {
        if (auxiliaryLocalWatches.has(key) && !isHeldByEditor(key)) {
          onError(aux.target.worktreePath, error)
        }
      }
    )
  }
}
