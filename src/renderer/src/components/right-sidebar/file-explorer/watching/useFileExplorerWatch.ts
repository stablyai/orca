import {
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import type { FsChangeEvent } from '#shared/file-watch/filesystem-change-event'
import { FileWatchEventBuffer } from '#shared/file-watch/filesystem-watch-event-buffer'
import type {
  DirCache,
  FileExplorerOperationOwner,
  FileExplorerTreeRefreshOptions,
  FileExplorerTreeRefreshOutcome,
  UseFileExplorerTreeResult
} from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerTreeOwner } from '@/lib/files/explorer/file-explorer-worktree-snapshots'
import type { InlineInput } from '../mutations/file-explorer-inline-input-row'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { FileExplorerCoverageDebtLedger } from './file-explorer-coverage-debt'
import { bindFileExplorerWatch } from './bind-file-explorer-watch'
import { useWindowsDriveFocusRefresh } from './file-explorer-windows-drive-focus-refresh'
import { getFileExplorerWatchTarget } from './file-explorer-watch-transport'
import { useFileExplorerSymlinkDirWatch } from './file-explorer-symlink-dir-watch'
import { useFileExplorerWorkspaceScope } from '../panel/file-explorer-workspace-context'

export type WatchRefs = {
  purgedCacheKeysRef: RefObject<Set<string>>
  purgedStoredExpandedKeysRef: RefObject<Set<string>>
  suppressedDerivedDisplayRootRef: RefObject<{ path: string; coalescing: boolean } | null>
  dirCacheRef: RefObject<Record<string, DirCache>>
  storedExpandedRef: RefObject<Set<string>>
  displayRootPathRef: RefObject<string | null>
  inlineInputRef: RefObject<InlineInput | null>
  dragSourceRef: RefObject<string | null>
  isNativeDragOverRef: RefObject<boolean>
  committedRef: RefObject<{
    activeWorktreeId: string | null
    worktreePath: string | null
    rightSidebarOpen: boolean
    reconcilePaused: boolean
  }>
  refreshDirRef: RefObject<(dirPath: string) => Promise<void>>
  refreshDirGroupRef: RefObject<UseFileExplorerTreeResult['refreshDirGroup']>
  refreshTreeRef: RefObject<
    (options?: FileExplorerTreeRefreshOptions) => Promise<FileExplorerTreeRefreshOutcome>
  >
  deferredRef: RefObject<FileWatchEventBuffer>
  deferredFullRefreshRef: RefObject<boolean>
  debtLedgerRef: RefObject<FileExplorerCoverageDebtLedger | null>
  activeResyncByWatchKeyRef: RefObject<Map<string, () => void>>
  flushDeferredRef: RefObject<((events: FsChangeEvent[], needsFullRefresh: boolean) => void) | null>
  consumeCoverageDebtRef: RefObject<(() => void) | null>
  pauseWatchRef: RefObject<(() => void) | null>
}
export type UseFileExplorerWatchParams = {
  /** The listening path: stays set while a Files search covers the tree. */
  worktreePath: string | null
  activeWorktreeId: string | null
  reconcilePaused?: boolean
  dirCache: Record<string, DirCache>
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  expanded: Set<string>
  displayRootPath: string | null
  setSelectedPath: Dispatch<SetStateAction<string | null>>
  refreshDir: (dirPath: string) => Promise<void>
  refreshDirGroup: UseFileExplorerTreeResult['refreshDirGroup']
  refreshTree: (options?: FileExplorerTreeRefreshOptions) => Promise<FileExplorerTreeRefreshOutcome>
  getCacheOwner: () => FileExplorerTreeOwner | null
  getLoadSession: () => number
  hasUnverifiedRestore: () => boolean
  markDirsStale: (paths: string[]) => void
  invalidateDirLoads: UseFileExplorerTreeResult['invalidateDirLoads']
  isDirLoadOutstanding: (dirPath: string) => boolean
  isDirStale: UseFileExplorerTreeResult['isDirStale']
  subscribeRestoreSettled: (listener: () => void) => () => void
  inlineInput: InlineInput | null
  dragSourcePath: string | null
  isNativeDragOver: boolean
  operationOwner?: FileExplorerOperationOwner
}

/** Reconcile tree caches from fs:changed; useEditorExternalWatch owns the watch IPC lifecycle. */
export function useFileExplorerWatch({
  worktreePath,
  activeWorktreeId,
  reconcilePaused = false,
  dirCache,
  setDirCache,
  expanded,
  displayRootPath,
  setSelectedPath,
  refreshDir,
  refreshDirGroup,
  refreshTree,
  getCacheOwner,
  getLoadSession,
  hasUnverifiedRestore,
  markDirsStale,
  invalidateDirLoads,
  isDirLoadOutstanding,
  isDirStale,
  subscribeRestoreSettled,
  inlineInput,
  dragSourcePath,
  isNativeDragOver,
  operationOwner
}: UseFileExplorerWatchParams): void {
  const explorerScope = useFileExplorerWorkspaceScope()
  const scopedHostId = explorerScope?.hostId
  // Subscribe by worktree ownership; focused host is only a legacy default.
  const { runtimeEnvironmentId, watchConnectionId } = useAppStoreFields(
    workspaceOwnerKeys,
    useShallow((s) => getFileExplorerWatchTarget(s, activeWorktreeId, operationOwner, scopedHostId))
  )
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const followSymlinks = useAppStoreKey(
    'settings',
    (settings) => settings?.followSymlinkedDirectories ?? false
  )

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
  const committedRef = useRef({ activeWorktreeId, worktreePath, rightSidebarOpen, reconcilePaused })
  const refreshDirRef = useRef(refreshDir)
  const refreshDirGroupRef = useRef(refreshDirGroup)
  const refreshTreeRef = useRef(refreshTree)
  const pauseWatchRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    const prev = committedRef.current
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
      prev.activeWorktreeId !== activeWorktreeId ||
      prev.worktreePath !== worktreePath
    ) {
      suppressedDerivedDisplayRootRef.current = null
      displayRootPathRef.current = displayRootPath
    }
    committedRef.current = { activeWorktreeId, worktreePath, rightSidebarOpen, reconcilePaused }
    refreshTreeRef.current = refreshTree
    refreshDirRef.current = refreshDir
    refreshDirGroupRef.current = refreshDirGroup
    if (
      !prev.reconcilePaused &&
      reconcilePaused &&
      prev.activeWorktreeId === activeWorktreeId &&
      prev.worktreePath === worktreePath
    ) {
      pauseWatchRef.current?.()
    }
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

  const recheckRepointedLinks = useFileExplorerSymlinkDirWatch({
    worktreeId: activeWorktreeId,
    localWorktreePath:
      runtimeEnvironmentId === null && watchConnectionId === null ? worktreePath : null,
    displayRootPath,
    dirCache,
    expanded
  })

  // Keep setup atomic to prevent cleanup-order races dropping events on rapid switches.
  useEffect(() => {
    if (!worktreePath || !activeWorktreeId || runtimeEnvironmentId === undefined) {
      return
    }

    return bindFileExplorerWatch({
      worktreePath,
      activeWorktreeId,
      hostId: scopedHostId,
      activeRuntimeEnvironmentId: runtimeEnvironmentId,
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
      refs: {
        purgedCacheKeysRef,
        purgedStoredExpandedKeysRef,
        suppressedDerivedDisplayRootRef,
        dirCacheRef,
        storedExpandedRef,
        displayRootPathRef,
        inlineInputRef,
        dragSourceRef,
        isNativeDragOverRef,
        committedRef,
        refreshDirRef,
        refreshDirGroupRef,
        refreshTreeRef,
        deferredRef,
        deferredFullRefreshRef,
        debtLedgerRef,
        activeResyncByWatchKeyRef,
        flushDeferredRef,
        consumeCoverageDebtRef,
        pauseWatchRef
      }
    })
  }, [
    worktreePath,
    activeWorktreeId,
    scopedHostId,
    runtimeEnvironmentId,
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
    recheckRepointedLinks
  ])

  useWindowsDriveFocusRefresh({
    worktreePath,
    runtimeEnvironmentId,
    paused: reconcilePaused,
    getLoadSession,
    refreshTreeRef
  })

  // Returning to the policy a hidden flip left owes one relist.
  useEffect(() => {
    consumeCoverageDebtRef.current?.()
  }, [followSymlinks])

  useEffect(() => {
    if (reconcilePaused || inlineInput !== null || dragSourcePath !== null || isNativeDragOver) {
      return
    }
    const flush = flushDeferredRef.current
    if (flush && (deferredRef.current.size > 0 || deferredFullRefreshRef.current)) {
      const needsFullRefresh = deferredFullRefreshRef.current
      deferredFullRefreshRef.current = false
      flush(deferredRef.current.take(), needsFullRefresh)
    }
    consumeCoverageDebtRef.current?.()
  }, [reconcilePaused, inlineInput, dragSourcePath, isNativeDragOver])
}
