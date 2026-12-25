import { useSyncExternalStore } from 'react'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import type { FsWatchPausedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import { createListenerSet } from '../../../../../../shared/collections/listener-set'
import { useAppStore } from '@/store/index'
import * as wo from '@/diagnostics/telemetry/workflow-outcomes'

// Local watch roots whose auto-reload main reports paused, plus roots whose watch request failed here.
const pausedByMain = new Set<string>()
const failedRequests = new Set<string>()
// Roots this renderer holds a watch on; a push that lands after release must not resurrect an entry.
const heldRoots = new Set<string>()
// Local roots known to have reached watching for sampled installs; private from UI subscriptions.
const watchingLossEligibleRoots = new Set<string>()
const subscribers = createListenerSet()

function rootKey(rootPath: string): string {
  return normalizeRuntimePathForComparison(rootPath)
}

function update(set: Set<string>, rootPath: string, on: boolean): void {
  const key = rootKey(rootPath)
  if (set.has(key) === on) {
    return
  }
  if (on) {
    set.add(key)
  } else {
    set.delete(key)
  }
  subscribers.notify()
}

export const disarmLocalWatchLossEligibility = (p: string): void => {
  if (watchingLossEligibleRoots.size > 0) {
    watchingLossEligibleRoots.delete(rootKey(p))
  }
}
export const armLocalWatchLossEligibility = (p: string, t: wo.WorkflowTelemetryInput): void => {
  if (wo.isWorkflowOutcomeCohortSelected(t)) {
    const key = rootKey(p)
    if (heldRoots.has(key)) {
      watchingLossEligibleRoots.add(key)
    }
  }
}
export function applyLocalWatchPausedPayload(payload: FsWatchPausedPayload): void {
  const key = rootKey(payload.worktreePath)
  if (payload.paused && !heldRoots.has(key)) {
    return
  }
  const wasPaused = pausedByMain.has(key)
  update(pausedByMain, payload.worktreePath, payload.paused)
  if (payload.paused && !wasPaused && watchingLossEligibleRoots.delete(key)) {
    const t = useAppStore.getState().settings?.telemetry
    wo.recordEditorRefresh(t, 'watch_lost', 'failed', 'watch_lost')
  }
}

export function noteLocalWatchRootHeld(rootPath: string): void {
  update(heldRoots, rootPath, true)
}

/** The renderer's own `watchWorktree` for this root rejected (true) or a later request succeeded (false). */
export function setLocalWatchRequestFailed(rootPath: string, failed: boolean): void {
  // A rejection that settles after release must not resurrect the root.
  if (failed && !heldRoots.has(rootKey(rootPath))) {
    return
  }
  update(failedRequests, rootPath, failed)
}

/** The renderer stopped holding this root, so main will no longer report on it. */
export function forgetLocalWatchRoot(rootPath: string): void {
  if (watchingLossEligibleRoots.size > 0) {
    watchingLossEligibleRoots.delete(rootKey(rootPath))
  }
  update(heldRoots, rootPath, false)
  update(pausedByMain, rootPath, false)
  update(failedRequests, rootPath, false)
}

/** The deepest held root containing the file is the watch that serves it (worktree, folder or tab-folder watch). */
export function isLocalFileWatchPaused(filePath: string | null | undefined): boolean {
  if (!filePath) {
    return false
  }
  const fileKey = rootKey(filePath)
  let owner: string | null = null
  for (const key of heldRoots) {
    const contains = fileKey === key || fileKey.startsWith(key.endsWith('/') ? key : `${key}/`)
    if (contains && (owner === null || key.length > owner.length)) {
      owner = key
    }
  }
  return owner !== null && (pausedByMain.has(owner) || failedRequests.has(owner))
}

export function useLocalFileWatchPaused(filePath: string | null | undefined): boolean {
  // A boolean snapshot: unrelated roots changing state don't re-render this file's header.
  return useSyncExternalStore(
    subscribers.subscribe,
    () => isLocalFileWatchPaused(filePath),
    () => false
  )
}

// Why at module load: the listener must exist before the first watchWorktree, whose pause push can arrive immediately.
if (typeof window !== 'undefined' && window.api?.fs?.onWatchPaused) {
  window.api.fs.onWatchPaused(applyLocalWatchPausedPayload)
}

export function __resetLocalWatchPauseStoreForTests(): void {
  pausedByMain.clear()
  failedRequests.clear()
  heldRoots.clear()
  watchingLossEligibleRoots.clear()
}
