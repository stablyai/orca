import { useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import type {
  FsChangedPayload,
  FsChangeEvent
} from '../../../../../../shared/file-watch/filesystem-change-event'
import { FileWatchEventBuffer } from '../../../../../../shared/file-watch/filesystem-watch-event-buffer'
import type {
  DirCache,
  FileExplorerOperationOwner,
  FileExplorerTreeRefreshOptions,
  FileExplorerTreeRefreshOutcome
} from '../tree/file-explorer-types'
import {
  fileExplorerTreeOwner,
  fileExplorerWorktreeSnapshotKey,
  type FileExplorerTreeOwner
} from '../tree/file-explorer-worktree-snapshots'
import type { InlineInput } from '../mutations/file-explorer-inline-input-row'
import { useAppStore } from '@/store/index'
import {
  isWorktreeCatchUpPayload,
  ORCA_WORKTREE_FILE_CHANGE_EVENT
} from '@/runtime/files/watching/worktree-file-change-event'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import {
  getFileExplorerOperationOwner,
  getFileExplorerOperationOwnerFromState,
  type FileExplorerOwnerState
} from '../navigation/file-explorer-operation-owner'
import { fileExplorerRefreshConcurrency } from './file-explorer-refresh-concurrency'
import { createFileExplorerWatchRefreshScheduler } from './file-explorer-watch-refresh-scheduler'
import { processFileExplorerFsPayload } from './file-explorer-watch-reconcile'
import { applyUnownedFileExplorerCleanup } from './file-explorer-watcher-reconcile'
import { deferFileExplorerWatchEvents } from './file-explorer-deferred-events'
import {
  createFileExplorerCoverageDebtController,
  createFileExplorerCoverageDebtLedger,
  type FileExplorerCoverageDebtLedger
} from './file-explorer-coverage-debt'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

import './file-explorer-watch-path'

type FileExplorerWatchOwnerState = Pick<
  FileExplorerOwnerState,
  'settings' | 'repos' | 'worktreesByRepo'
> &
  Partial<Omit<FileExplorerOwnerState, 'settings' | 'repos' | 'worktreesByRepo'>>

type UseFileExplorerWatchParams = {
  /** The listening path: stays set while a Files search covers the tree. */
  worktreePath: string | null
  activeWorktreeId: string | null
  dirCache: Record<string, DirCache>
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  expanded: Set<string>
  displayRootPath: string | null
  setSelectedPath: Dispatch<SetStateAction<string | null>>
  refreshDir: (dirPath: string) => Promise<void>
  refreshTree: (options?: FileExplorerTreeRefreshOptions) => Promise<FileExplorerTreeRefreshOutcome>
  getCacheOwner: () => FileExplorerTreeOwner | null
  getLoadSession: () => number
  hasUnverifiedRestore: () => boolean
  invalidateDirLoads: (roots: ReadonlySet<string>) => readonly string[]
  isDirLoadOutstanding: (dirPath: string) => boolean
  subscribeRestoreSettled: (listener: () => void) => () => void
  inlineInput: InlineInput | null
  dragSourcePath: string | null
  isNativeDragOver: boolean
  operationOwner?: FileExplorerOperationOwner
}

function getFileExplorerWatchOwner(
  state: FileExplorerWatchOwnerState,
  activeWorktreeId: string | null,
  expectedOwner?: FileExplorerOperationOwner
): FileExplorerOperationOwner | undefined {
  const ownerState: FileExplorerOwnerState = {
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
    settings: state.settings,
    repos: state.repos,
    worktreesByRepo: selectWorktreesByRepo(state),
    detectedWorktreesByRepo: state.detectedWorktreesByRepo ?? {},
    folderWorkspaces: state.folderWorkspaces ?? [],
    projectGroups: state.projectGroups ?? [],
    restoredRuntimeHostIdByWorkspaceSessionKey:
      state.restoredRuntimeHostIdByWorkspaceSessionKey ?? {}
  }
  const owner = getFileExplorerOperationOwnerFromState(ownerState, activeWorktreeId)
  if (expectedOwner && JSON.stringify(owner) !== JSON.stringify(expectedOwner)) {
    return undefined
  }
  return owner
}

export function getFileExplorerWatchRuntimeEnvironmentId(
  state: FileExplorerWatchOwnerState,
  activeWorktreeId: string | null,
  expectedOwner?: FileExplorerOperationOwner
): string | null | undefined {
  const owner = getFileExplorerWatchOwner(state, activeWorktreeId, expectedOwner)
  return !owner || owner.kind === 'unresolved'
    ? undefined
    : owner.kind === 'runtime'
      ? owner.environmentId
      : null
}

/** IPC payloads name the SSH connection they were watched on; a local and an SSH root can share a path. */
function getFileExplorerWatchConnectionId(
  state: FileExplorerWatchOwnerState,
  activeWorktreeId: string | null,
  expectedOwner?: FileExplorerOperationOwner
): string | null {
  const owner = getFileExplorerWatchOwner(state, activeWorktreeId, expectedOwner)
  return owner?.kind === 'ssh' ? owner.connectionId : null
}

/** Reconcile tree caches from fs:changed; useEditorExternalWatch owns the watch IPC lifecycle. */
export function useFileExplorerWatch({
  worktreePath,
  activeWorktreeId,
  dirCache,
  setDirCache,
  expanded,
  displayRootPath,
  setSelectedPath,
  refreshDir,
  refreshTree,
  getCacheOwner,
  getLoadSession,
  hasUnverifiedRestore,
  invalidateDirLoads,
  isDirLoadOutstanding,
  subscribeRestoreSettled,
  inlineInput,
  dragSourcePath,
  isNativeDragOver,
  operationOwner
}: UseFileExplorerWatchParams): void {
  // Subscribe by worktree ownership; focused host is only a legacy default.
  const activeRuntimeEnvironmentId = useAppStore((s) =>
    getFileExplorerWatchRuntimeEnvironmentId(s, activeWorktreeId, operationOwner)
  )
  const watchConnectionId = useAppStore((s) =>
    getFileExplorerWatchConnectionId(s, activeWorktreeId, operationOwner)
  )
  const rightSidebarOpen = useAppStore((s) => s.rightSidebarOpen)
  const followSymlinks = useAppStore((s) => s.settings?.followSymlinkedDirectories ?? false)

  // Keep handler values in refs to avoid listener resubscription on every render.
  const purgedCacheKeysRef = useRef(new Set<string>())
  const purgedStoredExpandedKeysRef = useRef(new Set<string>())
  const suppressedDerivedDisplayRootRef = useRef<{ path: string; coalescing: boolean } | null>(null)
  const dirCacheRef = useRef(dirCache)
  const storedExpandedRef = useRef(expanded)
  const displayRootPathRef = useRef(displayRootPath)
  useEffect(
    () => () => {
      purgedCacheKeysRef.current.clear()
      purgedStoredExpandedKeysRef.current.clear()
      suppressedDerivedDisplayRootRef.current = null
    },
    []
  )

  const inlineInputRef = useRef(inlineInput)
  inlineInputRef.current = inlineInput

  const dragSourceRef = useRef(dragSourcePath)
  dragSourceRef.current = dragSourcePath

  const isNativeDragOverRef = useRef(isNativeDragOver)
  isNativeDragOverRef.current = isNativeDragOver

  // A discarded render must not retire purge keys or let an old wave pass admission.
  const committedRef = useRef({ activeWorktreeId, worktreePath, rightSidebarOpen })
  const refreshDirRef = useRef(refreshDir)
  const refreshTreeRef = useRef(refreshTree)
  useLayoutEffect(() => {
    if (dirCacheRef.current !== dirCache) {
      purgedCacheKeysRef.current.clear()
      dirCacheRef.current = dirCache
    }
    if (storedExpandedRef.current !== expanded) {
      purgedStoredExpandedKeysRef.current.clear()
      storedExpandedRef.current = expanded
    }
    if (
      displayRootPathRef.current !== displayRootPath ||
      committedRef.current.activeWorktreeId !== activeWorktreeId ||
      committedRef.current.worktreePath !== worktreePath
    ) {
      suppressedDerivedDisplayRootRef.current = null
      displayRootPathRef.current = displayRootPath
    }
    committedRef.current = { activeWorktreeId, worktreePath, rightSidebarOpen }
    refreshTreeRef.current = refreshTree
    refreshDirRef.current = refreshDir
  })

  const deferredRef = useRef(new FileWatchEventBuffer())
  const deferredFullRefreshRef = useRef(false)
  const debtLedgerRef = useRef<FileExplorerCoverageDebtLedger | null>(null)
  const activeResyncByWatchKeyRef = useRef(new Map<string, () => void>())

  // Bridges from the main effect to the flush and policy effects without resubscribing.
  const flushDeferredRef = useRef<
    ((events: FsChangeEvent[], needsFullRefresh: boolean) => void) | null
  >(null)
  const consumeCoverageDebtRef = useRef<(() => void) | null>(null)

  // Keep setup atomic to prevent cleanup-order races dropping events on rapid switches.
  useEffect(() => {
    if (!worktreePath || !activeWorktreeId || activeRuntimeEnvironmentId === undefined) {
      return
    }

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
      fileExplorerWorktreeSnapshotKey(currentWorktreeId, currentWorktreePath)
    const ownsCache = (): boolean =>
      getCacheOwner()?.key === fileExplorerTreeOwner(currentWorktreeId, currentWorktreePath)?.key
    let disposed = false

    const debt = createFileExplorerCoverageDebtController({
      ledger,
      watchKey: currentWatchKey,
      getLoadSession,
      hasUnverifiedRestore: () => ownsCache() && hasUnverifiedRestore()
    })
    // Share one scheduler across transports and scope its lifetime to this worktree so navigation cannot refresh an old root.
    const owner = getFileExplorerOperationOwner(currentWorktreeId)
    const skipExpandedDir = (dirPath: string): boolean =>
      purgedStoredExpandedKeysRef.current.has(dirPath) ||
      (suppressedDerivedDisplayRootRef.current?.path === dirPath &&
        !storedExpandedRef.current.has(dirPath))
    const scheduler = createFileExplorerWatchRefreshScheduler({
      // A full refresh that starts before the purge renders must not reread what it removed.
      refreshTree: (options) => {
        const suppression = suppressedDerivedDisplayRootRef.current
        return refreshTreeRef.current({ ...options, skipDir: skipExpandedDir }).finally(() => {
          if (suppressedDerivedDisplayRootRef.current === suppression) {
            suppressedDerivedDisplayRootRef.current = null
          }
        })
      },
      refreshDir: (dirPath) => refreshDirRef.current(dirPath),
      // Expanded paths must exactly match resolved cache keys or full refresh may falsely claim coverage; normalize only the root.
      isCoveredByFullRefresh: (dirPath) =>
        normalizeRuntimePathForComparison(dirPath) ===
          normalizeRuntimePathForComparison(currentWorktreePath) ||
        ((storedExpandedRef.current.has(dirPath) || displayRootPathRef.current === dirPath) &&
          !skipExpandedDir(dirPath)),
      dirConcurrency: fileExplorerRefreshConcurrency(owner),
      getLoadSession,
      isAdmissible: () =>
        !disposed &&
        ownsCache() &&
        committedRef.current.activeWorktreeId === currentWorktreeId &&
        committedRef.current.worktreePath === currentWorktreePath,
      getWaveToken: debt.waveToken,
      onFullRefreshSettled: (outcome, session, admissible, waveToken) => {
        if (debt.settle(outcome, session, admissible, waveToken)) {
          requestFullRefresh()
        }
      }
    })
    function requestFullRefresh(): void {
      const newlyQueued = scheduler.requestFullRefresh()
      // Requests joining the deletion's queued wave share its suppression.
      if (newlyQueued && suppressedDerivedDisplayRootRef.current?.coalescing === false) {
        suppressedDerivedDisplayRootRef.current = null
      }
    }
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

    /** The cache and expansion as of every purge applied so far, rendered or not. */
    const currentTreeView = (): { cache: Record<string, DirCache>; expanded: Set<string> } => {
      const purgedCacheKeys = purgedCacheKeysRef.current
      const purgedExpandedKeys = purgedStoredExpandedKeysRef.current
      return {
        cache: purgedCacheKeys.size
          ? Object.fromEntries(
              Object.entries(dirCacheRef.current).filter(([key]) => !purgedCacheKeys.has(key))
            )
          : dirCacheRef.current,
        expanded: purgedExpandedKeys.size
          ? new Set([...storedExpandedRef.current].filter((key) => !purgedExpandedKeys.has(key)))
          : storedExpandedRef.current
      }
    }

    function processPayload(payload: FsChangedPayload): void {
      if (ownsCache()) {
        const displayRoot = displayRootPathRef.current
        const purged = processFileExplorerFsPayload({
          payload,
          currentWorktreePath,
          worktreeId: currentWorktreeId,
          ...currentTreeView(),
          displayRootPath: displayRoot,
          followSymlinks: useAppStore.getState().settings?.followSymlinkedDirectories ?? false,
          setDirCache,
          setSelectedPath,
          refreshDir: scheduler.requestDirRefresh,
          refreshTree: requestFullRefresh,
          invalidateDirLoads,
          cancelDirRefreshes: scheduler.cancelSubtrees,
          isDirLoadOutstanding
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
      if (events.length > 0) {
        processPayload({ worktreePath: currentWorktreePath, events })
      }
      if (needsFullRefresh) {
        if (ownsCache()) {
          requestFullRefresh()
        } else if (ownsCacheWorkspace()) {
          debt.record()
        }
      }
    }

    const handleFsChanged = (payload: FsChangedPayload): void => {
      if (
        normalizeRuntimePathForComparison(payload.worktreePath) !==
        normalizeRuntimePathForComparison(currentWorktreePath)
      ) {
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
      // Defer during inline input and both drag types so reconciliation cannot shift rows.
      if (
        inlineInputRef.current !== null ||
        dragSourceRef.current !== null ||
        isNativeDragOverRef.current
      ) {
        deferredFullRefreshRef.current = deferFileExplorerWatchEvents(
          deferred,
          deferredFullRefreshRef.current,
          payload.events,
          isWorktreeCatchUpPayload(payload)
        )
        return
      }

      processPayload(payload)
    }

    const handleRuntimeChange = (
      event: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]
    ): void => {
      if (event.detail.runtimeEnvironmentId === activeRuntimeEnvironmentId) {
        handleFsChanged(event.detail.payload)
      }
    }
    // IPC trees also need synthesized catch-up after watch reacquisition.
    const handleCatchUp = (event: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]): void => {
      if (
        event.detail.runtimeEnvironmentId === null &&
        isWorktreeCatchUpPayload(event.detail.payload) &&
        (event.detail.payload.connectionId ?? null) === watchConnectionId
      ) {
        handleFsChanged(event.detail.payload)
      }
    }
    let unsubscribeListener: (() => void) | null = null
    if (activeRuntimeEnvironmentId?.trim()) {
      // The app watcher owns recovery; a separate stream would strand this consumer after reconnect.
      window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleRuntimeChange)
    } else {
      unsubscribeListener = window.api.fs.onFsChanged((payload) => {
        if ((payload.connectionId ?? null) === watchConnectionId) {
          handleFsChanged(payload)
        }
      })
      window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleCatchUp)
    }
    // A restore that settled unverified is recovered now, not at the next filesystem event.
    const unsubscribeRestoreSettled = subscribeRestoreSettled(consumeCoverageDebt)

    return () => {
      // First and unconditional: no cancelled wave may start a read after this point.
      const hadCanceledWork = scheduler.cancel()
      disposed = true
      window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleRuntimeChange)
      window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleCatchUp)
      unsubscribeListener?.()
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
  }, [
    worktreePath,
    activeWorktreeId,
    activeRuntimeEnvironmentId,
    watchConnectionId,
    setDirCache,
    setSelectedPath,
    getCacheOwner,
    getLoadSession,
    hasUnverifiedRestore,
    invalidateDirLoads,
    isDirLoadOutstanding,
    subscribeRestoreSettled
  ])

  // Returning to the policy a hidden flip left owes one relist.
  useEffect(() => {
    consumeCoverageDebtRef.current?.()
  }, [followSymlinks])

  useEffect(() => {
    const flush = flushDeferredRef.current
    if (!flush || inlineInput !== null || dragSourcePath !== null || isNativeDragOver) {
      return
    }
    if (deferredRef.current.size === 0 && !deferredFullRefreshRef.current) {
      return
    }
    const needsFullRefresh = deferredFullRefreshRef.current
    deferredFullRefreshRef.current = false
    flush(deferredRef.current.take(), needsFullRefresh)
  }, [inlineInput, dragSourcePath, isNativeDragOver])
}
