import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { hasInteractiveActiveGitStatusConsumer } from '@/app-shell/platform/passive-macos-app-data-access'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../../../shared/file-access/cross-platform-path'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import type {
  ActiveRightSidebarTab,
  RightSidebarExplorerView
} from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  ORCA_WORKTREE_FILE_CHANGE_EVENT,
  type WorktreeFileChangeEventDetail
} from '@/runtime/files/watching/worktree-file-change-event'

const WATCH_REFRESH_DEBOUNCE_MS = 125

type UseGitStatusFileWatchRefreshParams = {
  activeConnectionId: string | null
  activeRepoSupportsGit: boolean
  activeWorktreeId: string | null
  runtimeEnvironmentId?: string | null
  enabled: boolean
  fetchStatus: () => void
  gitStatusHugeByWorktree: Record<string, unknown> | undefined
  /** Precomputed boolean from parent so callers avoid subscribing to raw openFiles/sidebar state twice. */
  interactiveConsumerVisible?: boolean
  isConnectionReady: (connectionId: string | null | undefined) => boolean
  openFiles?: OpenFile[]
  /** A section scoped to its own owner mounts only while shown, so it needs no sidebar consumer. */
  ownerScoped: boolean
  rightSidebarExplorerView?: RightSidebarExplorerView
  rightSidebarOpen?: boolean
  worktreePath: string | null
}

/** Watch-driven git refreshes follow a shown consumer, never a Files search the watch now outlives. */
export function shouldSubscribeGitStatusFileWatchRefresh(args: {
  enabled: boolean
  ownerScoped: boolean
  activeWorktreeId: string | null
  worktreePath: string | null
  activeRepoSupportsGit: boolean
  connectionReady: boolean
  huge: boolean
  rightSidebarOpen: boolean
  shownTab: ActiveRightSidebarTab
  shownSecondaryTab?: ActiveRightSidebarTab | null
  rightSidebarExplorerView?: RightSidebarExplorerView
  openFiles: OpenFile[]
}): boolean {
  return (
    args.enabled &&
    !!args.activeWorktreeId &&
    !!args.worktreePath &&
    args.activeRepoSupportsGit &&
    args.connectionReady &&
    !args.huge &&
    (args.ownerScoped ||
      hasInteractiveActiveGitStatusConsumer({
        activeWorktreeId: args.activeWorktreeId,
        worktreePath: args.worktreePath,
        rightSidebarOpen: args.rightSidebarOpen,
        rightSidebarTab: args.shownTab,
        rightSidebarSecondaryTab: args.shownSecondaryTab,
        rightSidebarExplorerView: args.rightSidebarExplorerView,
        openFiles: args.openFiles
      }))
  )
}

export function shouldRefreshGitStatusForFileChange(
  payload: FsChangedPayload,
  worktreePath: string
): boolean {
  if (
    normalizeRuntimePathForComparison(payload.worktreePath) !==
    normalizeRuntimePathForComparison(worktreePath)
  ) {
    return false
  }

  return payload.events.some((event) => {
    if (event.kind === 'overflow') {
      return true
    }
    if (event.isDirectory === true) {
      return false
    }
    return relativePathInsideRoot(worktreePath, event.absolutePath) !== null
  })
}

export function useGitStatusFileWatchRefresh({
  runtimeEnvironmentId,
  activeConnectionId,
  activeRepoSupportsGit,
  activeWorktreeId,
  enabled,
  fetchStatus,
  gitStatusHugeByWorktree,
  interactiveConsumerVisible,
  isConnectionReady,
  openFiles = [],
  ownerScoped,
  rightSidebarExplorerView,
  rightSidebarOpen,
  worktreePath
}: UseGitStatusFileWatchRefreshParams): void {
  // Only subscribe to rightSidebarTab when caller did not precompute interactiveConsumerVisible.
  const shownTab = useAppStoreFields(['rightSidebarEffectiveTab', 'rightSidebarTab'], (state) =>
    interactiveConsumerVisible !== undefined
      ? null
      : (state.rightSidebarEffectiveTab ?? state.rightSidebarTab)
  )
  const shownSecondaryTab = useAppStoreFields(
    ['rightSidebarSecondaryEffectiveTab', 'rightSidebarSecondaryTab'],
    (state) =>
      interactiveConsumerVisible !== undefined
        ? null
        : (state.rightSidebarSecondaryEffectiveTab ?? state.rightSidebarSecondaryTab)
  )
  const activeRuntimeEnvironmentId = useAppStore((state) =>
    runtimeEnvironmentId !== undefined
      ? runtimeEnvironmentId
      : runtimeEnvironmentIdOrLocalUnlessTwin(state, activeWorktreeId)
  )
  const fetchStatusRef = useRef(fetchStatus)
  fetchStatusRef.current = fetchStatus
  const shouldSubscribe =
    interactiveConsumerVisible !== undefined || shownTab === null
      ? enabled &&
        !!activeWorktreeId &&
        !!worktreePath &&
        activeRepoSupportsGit &&
        isConnectionReady(activeConnectionId) &&
        !(!!activeWorktreeId && !!gitStatusHugeByWorktree?.[activeWorktreeId]) &&
        (ownerScoped || interactiveConsumerVisible === true)
      : shouldSubscribeGitStatusFileWatchRefresh({
          enabled,
          ownerScoped,
          activeWorktreeId,
          worktreePath,
          activeRepoSupportsGit,
          connectionReady: isConnectionReady(activeConnectionId),
          huge: !!activeWorktreeId && !!gitStatusHugeByWorktree?.[activeWorktreeId],
          rightSidebarOpen: rightSidebarOpen ?? false,
          shownTab,
          shownSecondaryTab,
          rightSidebarExplorerView,
          openFiles
        })

  useEffect(() => {
    if (!shouldSubscribe || !worktreePath) {
      return
    }

    let refreshTimer: ReturnType<typeof setTimeout> | null = null

    const scheduleRefresh = (): void => {
      if (!isWindowVisible()) {
        return
      }
      // Nudge once per atomic-write burst; never delay an armed nudge or continuous agent writes could starve refresh.
      if (refreshTimer) {
        return
      }
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        if (!isWindowVisible()) {
          return
        }
        fetchStatusRef.current()
      }, WATCH_REFRESH_DEBOUNCE_MS)
    }
    const handleFsChanged = (event: Event): void => {
      const detail = (event as CustomEvent<WorktreeFileChangeEventDetail>).detail
      if (!detail) {
        return
      }
      if ((detail.runtimeEnvironmentId ?? null) !== (activeRuntimeEnvironmentId ?? null)) {
        return
      }
      const { payload } = detail
      if (shouldRefreshGitStatusForFileChange(payload, worktreePath)) {
        scheduleRefresh()
      }
    }
    window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleFsChanged as EventListener)

    return () => {
      if (refreshTimer) {
        clearTimeout(refreshTimer)
      }
      window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleFsChanged as EventListener)
    }
  }, [activeRuntimeEnvironmentId, shouldSubscribe, worktreePath])
}
