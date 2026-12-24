import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { EditorExternalWatchTarget } from './editor-external-watch-targets'
import {
  forgetLocalWatchRoot,
  noteLocalWatchRootHeld,
  setLocalWatchRequestFailed
} from '../reload-from-disk/editor-watch-pause-store'

export type WatchRootArgs = { worktreePath: string; connectionId: string | undefined }

export function watchTargetRootKey(
  worktreePath: string,
  runtimeEnvironmentId: string | null,
  connectionId: string | undefined
): string {
  // Why: a local and an SSH root can share a path; runtime streams are already per host.
  const hostScope = runtimeEnvironmentId !== null ? '' : (connectionId ?? '')
  return `${runtimeEnvironmentId ?? ''}::${hostScope}::${normalizeRuntimePathForComparison(worktreePath)}`
}

export function indexWatchTargetsByRoot(
  targets: readonly EditorExternalWatchTarget[]
): Map<string, EditorExternalWatchTarget[]> {
  const byRoot = new Map<string, EditorExternalWatchTarget[]>()
  for (const target of targets) {
    const key = watchTargetRootKey(
      target.worktreePath,
      target.runtimeEnvironmentId,
      target.connectionId
    )
    const list = byRoot.get(key)
    if (list) {
      list.push(target)
    } else {
      byRoot.set(key, [target])
    }
  }
  return byRoot
}

export function localWatchRoot(path: string): WatchRootArgs {
  return { worktreePath: path, connectionId: undefined }
}

/** 'deferred': main will install it when watcher capacity frees; 'failed': nothing is watching it. */
export type WatchRootStatus = 'pending' | 'watching' | 'deferred' | 'failed'

type HeldWatchRoot = {
  args: WatchRootArgs
  consumers: number
  installed: Promise<void>
  status: WatchRootStatus
  /** Bumped by each request and by release, so a superseded completion can't touch pause state. */
  requestGeneration: number
}

/** Local and SSH watch roots held by this renderer, counted per physical root. */
export type HeldWatchRoots = Map<string, HeldWatchRoot>

// Renderer-wide coordination so auxiliary local explorer watches (e.g. bot managed folders)
// share main's single per-sender listener with useEditorExternalWatch without tearing it down.
const activeEditorWatchRoots = new Set<HeldWatchRoots>()
const auxiliaryLocalWatchCounts = new Map<string, number>()
const pendingHandOversByKey = new Map<string, Set<(payload: FsChangedPayload) => void>>()

function isHeldByAnyEditorWatch(key: string): boolean {
  for (const roots of activeEditorWatchRoots) {
    if (roots.has(key)) {
      return true
    }
  }
  return false
}

function unwatchAndDeliverHandOvers(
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

/** Acquires a local watch root for an auxiliary UI consumer without duplicating or tearing down editor watches. */
export function acquireSharedLocalWatchRoot(worktreePath: string): Promise<void> {
  const target = localWatchRoot(worktreePath)
  const key = getWatchRootKey(target)
  const prev = auxiliaryLocalWatchCounts.get(key) ?? 0
  auxiliaryLocalWatchCounts.set(key, prev + 1)
  if (prev > 0) {
    return Promise.resolve()
  }
  let revalidated: Promise<void> | undefined
  for (const roots of activeEditorWatchRoots) {
    if (roots.has(key)) {
      revalidated = revalidateWatchRoot(roots, target, () => undefined) ?? roots.get(key)?.installed
      break
    }
  }
  if (revalidated) {
    return revalidated.catch(() => undefined)
  }
  return window.api.fs
    .watchWorktree(target)
    .then(() => undefined)
    .catch(() => undefined)
}

/** Releases an auxiliary local watch root, calling unwatch only when neither editor nor other consumers hold it. */
export function releaseSharedLocalWatchRoot(worktreePath: string): void {
  const target = localWatchRoot(worktreePath)
  const key = getWatchRootKey(target)
  const prev = auxiliaryLocalWatchCounts.get(key) ?? 0
  if (prev <= 1) {
    auxiliaryLocalWatchCounts.delete(key)
  } else {
    auxiliaryLocalWatchCounts.set(key, prev - 1)
    return
  }
  if (isHeldByAnyEditorWatch(key)) {
    return
  }
  unwatchAndDeliverHandOvers(target, key)
}

/** Resets auxiliary watch ref-counts between isolated unit tests. */
export function resetSharedLocalWatchRootsForTests(): void {
  auxiliaryLocalWatchCounts.clear()
  activeEditorWatchRoots.clear()
  pendingHandOversByKey.clear()
}

// Why: main keeps one listener per renderer and root, so two workspace ids on one directory must share one watch.
function getWatchRootKey(target: WatchRootArgs): string {
  return `${target.connectionId ?? 'local'}::${normalizeRuntimePathForComparison(target.worktreePath)}`
}

/** Resolves once the root's watch request has settled, including when another consumer started it. */
export function acquireWatchRoot(
  roots: HeldWatchRoots,
  target: WatchRootArgs,
  onError: (error: unknown) => void
): Promise<void> {
  activeEditorWatchRoots.add(roots)
  const key = getWatchRootKey(target)
  const held = roots.get(key)
  if (held) {
    held.consumers += 1
    // Why: a failed request is not a watch; the next workspace to need this root retries it. A deferred one is already queued in main.
    if (held.status === 'failed') {
      requestWatch(held, onError)
    }
    return held.installed
  }
  const root: HeldWatchRoot = {
    args: { worktreePath: target.worktreePath, connectionId: target.connectionId },
    consumers: 1,
    installed: Promise.resolve(),
    status: 'pending',
    requestGeneration: 0
  }
  roots.set(key, root)
  if (root.args.connectionId === undefined) {
    noteLocalWatchRootHeld(root.args.worktreePath)
  }
  requestWatch(root, onError)
  return root.installed
}

export function watchRootStatus(
  roots: HeldWatchRoots,
  target: WatchRootArgs
): WatchRootStatus | undefined {
  return roots.get(getWatchRootKey(target))?.status
}

/** Re-requests a held root whose last request failed, without adding a consumer. */
export function retryFailedWatchRoot(
  roots: HeldWatchRoots,
  target: WatchRootArgs,
  onError: (error: unknown) => void
): Promise<void> | undefined {
  const held = roots.get(getWatchRootKey(target))
  if (held?.status !== 'failed') {
    return undefined
  }
  requestWatch(held, onError)
  return held.installed
}

/** Re-asks main about a settled root another consumer started, without adding a consumer. */
export function revalidateWatchRoot(
  roots: HeldWatchRoots,
  target: WatchRootArgs,
  onError: (error: unknown) => void
): Promise<void> | undefined {
  const held = roots.get(getWatchRootKey(target))
  if (!held || held.status === 'pending') {
    return undefined
  }
  requestWatch(held, onError)
  return held.installed
}

/** Main resyncs a root when a deferred install lands, but also after other catch-ups, so a deferred root re-asks. */
export function refreshDeferredWatchRoot(
  roots: HeldWatchRoots,
  target: WatchRootArgs,
  onError: (error: unknown) => void
): Promise<void> | undefined {
  const held = roots.get(getWatchRootKey(target))
  if (held?.status !== 'deferred') {
    return undefined
  }
  requestWatch(held, onError)
  return held.installed
}

function requestWatch(root: HeldWatchRoot, onError: (error: unknown) => void): void {
  root.status = 'pending'
  const generation = ++root.requestGeneration
  // Only the latest request of a still-held root speaks for this renderer's pause state.
  const isLocal = () =>
    root.args.connectionId === undefined && root.requestGeneration === generation
  root.installed = window.api.fs.watchWorktree(root.args).then(
    (result) => {
      // Why undefined is watching: remote roots and older mains resolve without an outcome.
      root.status =
        result === 'unavailable' ? 'failed' : result === 'deferred' ? 'deferred' : 'watching'
      // Main pushes deferred/unwatchable pauses itself; only a rejected request is ours to report.
      if (isLocal()) {
        setLocalWatchRequestFailed(root.args.worktreePath, false)
      }
    },
    (error: unknown) => {
      root.status = 'failed'
      // An unwatched local root has no auto-reload; the editor's reload control says so.
      if (isLocal()) {
        setLocalWatchRequestFailed(root.args.worktreePath, true)
      }
      onError(error)
    }
  )
}

/** With `onHandOver`, main returns the events it had queued for this window on that root, so a successor watch loses none. */
export function releaseWatchRoot(
  roots: HeldWatchRoots,
  target: WatchRootArgs,
  onHandOver?: (payload: FsChangedPayload) => void
): void {
  const key = getWatchRootKey(target)
  const held = roots.get(key)
  if (!held) {
    return
  }
  held.consumers -= 1
  if (held.consumers > 0) {
    return
  }
  roots.delete(key)
  if (roots.size === 0) {
    activeEditorWatchRoots.delete(roots)
  }
  forgetHeldLocalRoot(held)
  if (held.args.connectionId === undefined && (auxiliaryLocalWatchCounts.get(key) ?? 0) > 0) {
    if (onHandOver) {
      let existing = pendingHandOversByKey.get(key)
      if (!existing) {
        existing = new Set()
        pendingHandOversByKey.set(key, existing)
      }
      existing.add(onHandOver)
    }
    return
  }
  unwatchAndDeliverHandOvers(held.args, key, onHandOver)
}

function forgetHeldLocalRoot(held: HeldWatchRoot): void {
  held.requestGeneration += 1
  if (held.args.connectionId === undefined) {
    forgetLocalWatchRoot(held.args.worktreePath)
  }
}

/** Re-requests every held local root after a backend restart; notifies once each still-held root settles. */
export function reacquireLocalWatchRoots(
  roots: HeldWatchRoots,
  onError: (worktreePath: string, error: unknown) => void,
  onSettled: (worktreePath: string, status: WatchRootStatus) => void
): void {
  for (const held of roots.values()) {
    if (held.args.connectionId !== undefined) {
      continue
    }
    requestWatch(held, (error) => onError(held.args.worktreePath, error))
    const generation = held.requestGeneration
    void held.installed.then(() => {
      if (held.requestGeneration === generation) {
        onSettled(held.args.worktreePath, held.status)
      }
    })
  }
}

export function releaseAllWatchRoots(roots: HeldWatchRoots): void {
  activeEditorWatchRoots.delete(roots)
  for (const [key, held] of roots.entries()) {
    forgetHeldLocalRoot(held)
    if (
      held.args.connectionId === undefined &&
      ((auxiliaryLocalWatchCounts.get(key) ?? 0) > 0 || isHeldByAnyEditorWatch(key))
    ) {
      continue
    }
    unwatchAndDeliverHandOvers(held.args, key)
  }
  roots.clear()
}
