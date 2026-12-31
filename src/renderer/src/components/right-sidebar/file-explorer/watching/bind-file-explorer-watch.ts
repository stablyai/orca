import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import {
  fileExplorerTreeOwner,
  fileExplorerWorktreeSnapshotKey
} from '@/lib/files/explorer/file-explorer-worktree-snapshots'
import { useAppStore } from '@/store/index'
import { isWorktreeCatchUpPayload } from '@/runtime/files/watching/worktree-file-change-event'
import { isExplorerLinkedFolder } from '@/lib/editor/external-changes/watching/explorer-linked-folders'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { createFileExplorerWatchRefresh } from './file-explorer-watch-refresh'
import { processFileExplorerFsPayload } from './file-explorer-watch-reconcile'
import {
  applyUnownedFileExplorerCleanup,
  createSubtreeMatcher
} from './file-explorer-watcher-reconcile'
import {
  deferFileExplorerWatchEvents,
  getDeferredDisplayRootFate
} from './file-explorer-deferred-events'
import {
  createFileExplorerCoverageDebtController,
  createFileExplorerCoverageDebtLedger
} from './file-explorer-coverage-debt'
import { subscribeFileExplorerWatch } from './file-explorer-watch-transport'
import type { UseFileExplorerWatchParams, WatchRefs } from './useFileExplorerWatch'

type WatchBindingParams = Pick<
  UseFileExplorerWatchParams,
  | 'setDirCache'
  | 'setSelectedPath'
  | 'getCacheOwner'
  | 'getLoadSession'
  | 'hasUnverifiedRestore'
  | 'markDirsStale'
  | 'invalidateDirLoads'
  | 'isDirLoadOutstanding'
  | 'isDirStale'
  | 'subscribeRestoreSettled'
> & {
  worktreePath: string
  activeWorktreeId: string
  hostId?: ExecutionHostId
  activeRuntimeEnvironmentId: string | null
  watchConnectionId: string | null
  recheckRepointedLinks: (payload: FsChangedPayload) => void
  refs: WatchRefs
}

export function bindFileExplorerWatch({
  worktreePath,
  activeWorktreeId,
  hostId,
  activeRuntimeEnvironmentId,
  watchConnectionId,
  setDirCache,
  setSelectedPath,
  getCacheOwner,
  getLoadSession,
  hasUnverifiedRestore,
  markDirsStale,
  invalidateDirLoads,
  isDirLoadOutstanding,
  isDirStale,
  subscribeRestoreSettled,
  recheckRepointedLinks,
  refs
}: WatchBindingParams): () => void {
  const {
    purgedCacheKeysRef,
    purgedStoredExpandedKeysRef,
    suppressedDerivedDisplayRootRef,
    dirCacheRef,
    displayRootPathRef,
    inlineInputRef,
    dragSourceRef,
    isNativeDragOverRef,
    committedRef,
    deferredRef,
    deferredFullRefreshRef,
    debtLedgerRef,
    activeResyncByWatchKeyRef,
    flushDeferredRef,
    consumeCoverageDebtRef
  } = refs
  const currentWorktreePath = worktreePath
  const currentWorktreeId = activeWorktreeId
  const deferred = deferredRef.current
  const ledger = (debtLedgerRef.current ??= createFileExplorerCoverageDebtLedger())
  const activeResyncByWatchKey = activeResyncByWatchKeyRef.current
  // The Files pane is keyed by operation owner (FileExplorer.tsx), so a host switch remounts this hook.
  const currentWatchKey = JSON.stringify([
    currentWorktreeId,
    normalizeRuntimePathForComparison(currentWorktreePath),
    activeRuntimeEnvironmentId,
    watchConnectionId
  ])
  // Evaluated per call: a policy reset re-keys the cache owner without re-running this effect.
  const ownsCacheWorkspace = (): boolean =>
    getCacheOwner()?.workspaceKey ===
    fileExplorerWorktreeSnapshotKey(currentWorktreeId, currentWorktreePath, hostId)
  const ownsCache = (): boolean =>
    getCacheOwner()?.key ===
    fileExplorerTreeOwner(currentWorktreeId, currentWorktreePath, undefined, hostId)?.key
  let disposed = false
  let deferredDisplayRoot: { path: string; recreated: boolean } | null = null

  const debt = createFileExplorerCoverageDebtController({
    ledger,
    watchKey: currentWatchKey,
    getLoadSession,
    hasUnverifiedRestore: () => ownsCache() && hasUnverifiedRestore()
  })
  const { scheduler, requestFullRefresh, currentTreeView } = createFileExplorerWatchRefresh({
    currentWorktreeId,
    currentWorktreePath,
    getLoadSession,
    debt,
    refs,
    isAdmissible: () =>
      !disposed &&
      ownsCache() &&
      committedRef.current.activeWorktreeId === currentWorktreeId &&
      committedRef.current.worktreePath === currentWorktreePath
  })
  // Bounded: at most one queued debt refresh, and the controller rejects it while one is in flight.
  const consumeCoverageDebt = (): void => {
    if (!disposed && debt.consume(ownsCache())) {
      requestFullRefresh()
    }
  }
  const requestActiveResync = (): void => {
    if (ownsCache()) {
      requestFullRefresh()
    } else if (ownsCacheWorkspace()) {
      debt.record()
    }
  }
  activeResyncByWatchKey.set(currentWatchKey, requestActiveResync)
  consumeCoverageDebtRef.current = consumeCoverageDebt
  consumeCoverageDebt()

  const shouldRetryDisplayRoot = (path: string | null): boolean =>
    path !== null &&
    (isDirLoadOutstanding(path) ||
      (!purgedCacheKeysRef.current.has(path) && dirCacheRef.current[path]?.error !== undefined))

  function processPayload(payload: FsChangedPayload, fromLinkedFolder = false): void {
    if (ownsCache()) {
      const displayRoot = displayRootPathRef.current
      let needsFullRefresh = false
      const purged = processFileExplorerFsPayload({
        payload,
        fromLinkedFolder,
        currentWorktreePath,
        worktreeId: currentWorktreeId,
        ...currentTreeView(),
        displayRootPath: displayRoot,
        followSymlinks: useAppStore.getState().settings?.followSymlinkedDirectories ?? false,
        setDirCache,
        setSelectedPath,
        refreshDir: scheduler.requestDirRefresh,
        refreshTree: () => {
          needsFullRefresh = true
        },
        markDirsStale,
        invalidateDirLoads,
        cancelDirRefreshes: scheduler.cancelSubtrees,
        isDirLoadOutstanding,
        isDirStale
      })
      if (purged) {
        for (const key of purged.purgedCacheKeys) {
          purgedCacheKeysRef.current.add(key)
        }
        for (const key of purged.purgedStoredExpandedKeys) {
          purgedStoredExpandedKeysRef.current.add(key)
        }
        if (displayRoot && displayRootPathRef.current === displayRoot) {
          if (purged.displayRootFate === 'removed') {
            const suppression = { path: displayRoot, coalescing: true }
            suppressedDerivedDisplayRootRef.current = suppression
            // Include other notifications from this turn even before a full refresh is queued.
            queueMicrotask(() => {
              suppression.coalescing = false
            })
          } else if (purged.displayRootFate === 'recreated') {
            suppressedDerivedDisplayRootRef.current = null
          }
        }
      }
      if (needsFullRefresh) {
        const fate = purged?.displayRootFate
        requestFullRefresh(
          fate === 'recreated' || (fate !== 'removed' && shouldRetryDisplayRoot(displayRoot))
        )
      }
      consumeCoverageDebt()
      return
    }
    // Another policy's or workspace's listings must not be mutated or read under this owner.
    const ownsWorkspace = ownsCacheWorkspace()
    applyUnownedFileExplorerCleanup(
      currentWorktreeId,
      currentWorktreePath,
      payload.events,
      ownsWorkspace ? setSelectedPath : undefined
    )
    if (ownsWorkspace) {
      debt.record()
    }
  }

  flushDeferredRef.current = (events, needsFullRefresh) => {
    const displayRoot = displayRootPathRef.current
    const fate = deferredDisplayRoot?.path === displayRoot ? deferredDisplayRoot : null
    deferredDisplayRoot = null
    if (events.length > 0) {
      processPayload({ worktreePath: currentWorktreePath, events })
    }
    if (needsFullRefresh) {
      if (ownsCache()) {
        requestFullRefresh(fate?.recreated ?? shouldRetryDisplayRoot(displayRoot))
      } else if (ownsCacheWorkspace()) {
        debt.record()
      }
    }
  }

  const handleFsChanged = (payload: FsChangedPayload): void => {
    const fromLinkedFolder =
      normalizeRuntimePathForComparison(payload.worktreePath) !==
      normalizeRuntimePathForComparison(currentWorktreePath)
    if (fromLinkedFolder && !isExplorerLinkedFolder(currentWorktreeId, payload.worktreePath)) {
      return
    }
    if (disposed) {
      // Reachable only when Electron's emit, which calls a listener snapshot, reaches a removed
      // IPC listener after its replacement's setup. The key is host-qualified and the debt is
      // session-bound, so the replacement's resync can only record or refresh its own workspace.
      const requestReplacementResync = activeResyncByWatchKey.get(currentWatchKey)
      if (requestReplacementResync) {
        requestReplacementResync()
      } else if (ownsCacheWorkspace()) {
        debt.record()
      }
      return
    }
    // This window's own catch-up for a link: its watch just started, so any folder listed below it may be out of date.
    const linkWatchStarted = fromLinkedFolder && isWorktreeCatchUpPayload(payload)
    if (!linkWatchStarted) {
      recheckRepointedLinks(payload)
    }
    // Defer during inline input and both drag types so reconciliation cannot shift rows.
    if (
      inlineInputRef.current !== null ||
      dragSourceRef.current !== null ||
      isNativeDragOverRef.current
    ) {
      const displayRoot = displayRootPathRef.current
      if (displayRoot) {
        const fate = getDeferredDisplayRootFate(payload.events, currentWorktreePath, displayRoot)
        if (fate !== 'untouched') {
          deferredDisplayRoot = { path: displayRoot, recreated: fate === 'recreated' }
        }
      }
      deferredFullRefreshRef.current = deferFileExplorerWatchEvents(
        deferred,
        deferredFullRefreshRef.current,
        payload.events,
        isWorktreeCatchUpPayload(payload)
      )
      return
    }

    // A linked folder's own watch reports paths under the link, which is inside the worktree.
    const events = linkWatchStarted
      ? Object.keys(currentTreeView().cache)
          .filter(createSubtreeMatcher(new Set([payload.worktreePath])))
          .map((absolutePath) => ({ kind: 'update' as const, absolutePath, isDirectory: true }))
      : payload.events
    processPayload(
      fromLinkedFolder ? { ...payload, worktreePath: currentWorktreePath, events } : payload,
      fromLinkedFolder
    )
  }

  const unsubscribeWatch = subscribeFileExplorerWatch(
    activeRuntimeEnvironmentId,
    watchConnectionId,
    handleFsChanged
  )
  // A restore that settled unverified is recovered now, not at the next filesystem event.
  const unsubscribeRestoreSettled = subscribeRestoreSettled(consumeCoverageDebt)

  return () => {
    // First and unconditional: no cancelled wave may start a read after this point.
    const hadCanceledWork = scheduler.cancel()
    disposed = true
    unsubscribeWatch()
    unsubscribeRestoreSettled()
    if (activeResyncByWatchKey.get(currentWatchKey) === requestActiveResync) {
      activeResyncByWatchKey.delete(currentWatchKey)
    }
    // Buffered removals still get their cleanup; relisting is owed through the debt below.
    const hadDeferredWork = deferred.size > 0 || deferredFullRefreshRef.current
    deferredFullRefreshRef.current = false
    const events = deferred.take()
    if (events.length > 0) {
      if (ownsCache()) {
        processFileExplorerFsPayload({
          payload: { worktreePath: currentWorktreePath, events },
          currentWorktreePath,
          worktreeId: currentWorktreeId,
          ...currentTreeView(),
          setDirCache,
          setSelectedPath,
          refreshDir: () => {},
          refreshTree: () => {},
          markDirsStale,
          invalidateDirLoads,
          isDirLoadOutstanding
        })
      } else {
        applyUnownedFileExplorerCleanup(
          currentWorktreeId,
          currentWorktreePath,
          events,
          ownsCacheWorkspace() ? setSelectedPath : undefined
        )
      }
    }
    const committed = committedRef.current
    if (
      ownsCacheWorkspace() &&
      ((committed.rightSidebarOpen && committed.activeWorktreeId !== currentWorktreeId) ||
        hadCanceledWork ||
        hadDeferredWork)
    ) {
      debt.record()
    }
    debt.dispose()
    flushDeferredRef.current = null
    consumeCoverageDebtRef.current = null
  }
}
