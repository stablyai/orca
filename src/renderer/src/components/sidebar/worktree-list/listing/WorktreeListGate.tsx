import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { SidebarLoadingStatus } from '@/components/sidebar/SidebarLoadingStatus'
import {
  isSecondaryAppWindow,
  useCurrentWindowProjectScope
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  ProjectsShortcutContext,
  useProjectsShortcutGate
} from '../controls/use-projects-collapse-shortcut'
import { WorktreeListShortcutKeyboard } from '../navigation/WorktreeListShortcutKeyboard'
import { FOCUS_SIDEBAR_PROJECTS_EVENT, focusProjects } from '../navigation/focus-workspace-surface'
import { watchHeldRename, watchSidebarInput } from '../navigation/watch-pending-sidebar-rename'
import { useHeldWorkspaceRevealRequest } from '../navigation/use-workspace-reveal-body-redirect'
import { SidebarWorktreeListEmptyState } from './EmptyState'
import { useSidebarListFilters } from './use-sidebar-list-filters'
import { setVisibleWorktreeShortcutTargets } from './visible-worktrees'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { WorktreeListChunk as Full, preloadWorktreeList } from './worktree-list-chunks'

export type WorktreeListProps = {
  visible: boolean
  tabbedSections?: boolean
  focusOnMount?: boolean
  scrollOffsetRef: React.MutableRefObject<number>
  scrollAnchorRef: React.MutableRefObject<VirtualizedScrollAnchor>
  workspaceBoardOpen?: boolean
  onWorktreeCardClick?: () => void
  onWorkspaceBoardDragPreviewStart?: () => void
  onWorkspaceBoardDragPreviewCommit?: () => void
  onWorkspaceBoardDragPreviewCancel?: () => void
  projectsCollapseTarget?: HTMLElement | null
}

// Set while this profile lists a project, so a later launch loads the full list alongside startup.
const LISTED_HINT_KEY = 'orca.sidebar.projectsListed.v1'

function readListedHint(): boolean {
  try {
    return localStorage.getItem(LISTED_HINT_KEY) === '1'
  } catch {
    return false
  }
}

function writeListedHint(listed: boolean): void {
  try {
    if (listed) {
      localStorage.setItem(LISTED_HINT_KEY, '1')
    } else {
      localStorage.removeItem(LISTED_HINT_KEY)
    }
  } catch {
    // Storage unavailable: the list loads once startup reports a project.
  }
}

// Scoped Projects lists do not need the persisted hint.
const secondaryWindow = isSecondaryAppWindow()
if (secondaryWindow || readListedHint()) {
  preloadWorktreeList()
}

const LISTED_KEYS = ['repos', 'projectGroups', 'folderWorkspaces'] as const
const LIST_CONTAINER_SELECTOR = '[data-worktree-sidebar-container]'
const EMPTY_BUTTON_SELECTOR = `${LIST_CONTAINER_SELECTOR} button`
const LIST_SELECTOR = '[data-worktree-sidebar]'

type PendingFocus = 'empty' | 'list' | 'startup' | 'retry' | null

function GateEmptyState({
  pendingFocus
}: {
  pendingFocus: React.RefObject<PendingFocus>
}): React.JSX.Element {
  const { hasFilters, clearFilters } = useSidebarListFilters()
  const projectWindowScope = useCurrentWindowProjectScope()
  // Layout cleanup runs before React detaches the node, while its button still holds focus.
  useLayoutEffect(
    () => () => {
      // Clear Filters and New workspace are mutually exclusive.
      if (!pendingFocus.current && document.activeElement?.matches(EMPTY_BUTTON_SELECTOR)) {
        pendingFocus.current = 'empty'
      }
    },
    [pendingFocus]
  )
  return (
    <SidebarWorktreeListEmptyState
      hasFilters={hasFilters}
      onClearFilters={clearFilters}
      projectWindowScope={projectWindowScope}
    />
  )
}

/**
 * The Projects list. With no project, project group or folder workspace it renders the empty
 * state only; the full list (rows, drag, reveal, selection) loads once one exists.
 */
export function WorktreeListGate(props: WorktreeListProps): React.JSX.Element {
  const { tabbedSections, ...listProps } = props
  const { visible } = listProps
  const listed = useAppStoreFields(
    LISTED_KEYS,
    (s) => s.repos.length > 0 || s.projectGroups.length > 0 || selectFolderWorkspaces(s).length > 0
  )
  const startupCompleted = useAppStoreKey('startupWorktreeRefreshCompleted')
  // Sticky: the full list owns its dialogs and selection, so it never unmounts back to the gate.
  const [full, setFull] = useState(Full.isLoaded)
  const [viewportPending, setViewportPending] = useState<boolean | 'empty' | null>(null)
  const mounted = viewportPending !== null
  const startupPending = !startupCompleted
  const hasList = listed || full
  // A repo can arrive before its rows, even when both chunks are already cached.
  const waitingForFocus = mounted
    ? startupPending && viewportPending === 'empty'
    : startupPending || hasList
  const [fallbackNode, setFallbackNode] = useState<HTMLDivElement | null>(null)
  const pendingFocus = useRef<PendingFocus>(props.focusOnMount ? 'startup' : null)

  const handleViewportPendingChange = useCallback((pending: boolean | null, empty?: boolean) => {
    // Layout cleanup runs before a failed viewport takes the focused listbox with it.
    const active = document.activeElement
    if (pending === null && active?.matches(LIST_SELECTOR)) {
      pendingFocus.current = 'list'
    } else if (pendingFocus.current === 'empty') {
      pendingFocus.current = null
      if (empty && active === document.body) {
        document
          .querySelector<HTMLButtonElement>(EMPTY_BUTTON_SELECTOR)
          ?.focus({ preventScroll: true })
      }
    }
    setViewportPending(empty ? 'empty' : pending)
  }, [])

  // Warm both chunks before paint. WithFallback owns the only recovery attempt until Retry.
  useLayoutEffect(() => {
    if (!full && listed) {
      preloadWorktreeList()
      setFull(true)
    }
    // Only the empty state publishes no targets. Pending shortcuts derive rows from the store.
    if (!full && !listed) {
      setVisibleWorktreeShortcutTargets([])
      return () => setVisibleWorktreeShortcutTargets(null)
    }
    return undefined
  }, [full, listed])

  useLayoutEffect(() => {
    const focus = pendingFocus.current
    if (waitingForFocus) {
      if (
        focus === 'retry' &&
        viewportPending === 'empty' &&
        !useAppStore.getState().pendingRevealWorktree?.beginRename
      ) {
        const button = document.querySelector<HTMLButtonElement>(EMPTY_BUTTON_SELECTOR)
        if (button) {
          pendingFocus.current = 'startup'
          focusProjects(() => button)
        }
      }
      return watchSidebarInput(() => {
        pendingFocus.current = null
      })
    }
    pendingFocus.current = null
    if (viewportPending === null || !focus) {
      return
    }
    const container = document.querySelector<HTMLElement>(LIST_CONTAINER_SELECTOR)
    const list = container?.querySelector<HTMLElement>(LIST_SELECTOR)
    if (focus === 'startup' && !list) {
      return
    }
    // Retry still owns focus if the viewport fails before the rename editor can take it.
    if (useAppStore.getState().pendingRevealWorktree?.beginRename) {
      pendingFocus.current = focus
      const stop = watchHeldRename(() => {
        pendingFocus.current = null
        stop()
      })
      return stop
    }
    if (
      focus === 'startup' &&
      props.focusOnMount &&
      list?.closest('[data-sidebar-tabs-list] [inert]')
    ) {
      // Keep the request if the viewport changes before this frame.
      pendingFocus.current = focus
      const frame = requestAnimationFrame(() => {
        stopWatching()
        if (pendingFocus.current !== focus || !list.isConnected) {
          return
        }
        pendingFocus.current = null
        window.dispatchEvent(new Event(FOCUS_SIDEBAR_PROJECTS_EVENT))
        focusProjects(() => list)
      })
      const cancel = (): void => {
        cancelAnimationFrame(frame)
        stopWatching()
      }
      const stopWatching = watchSidebarInput(() => {
        pendingFocus.current = null
        cancel()
      })
      return cancel
    }
    if (list !== document.activeElement) {
      focusProjects(() => list ?? container?.querySelector('button') ?? container)
    }
    return undefined
  }, [props.focusOnMount, viewportPending, waitingForFocus])

  const projectsShortcut = useProjectsShortcutGate(hasList)
  const releaseReveal = useHeldWorkspaceRevealRequest(hasList && !mounted ? 'projects' : null)

  useEffect(() => {
    if (listed || startupCompleted) {
      writeListedHint(listed)
    }
  }, [listed, startupCompleted])

  const focusAfterRetry = useCallback(() => {
    pendingFocus.current = 'retry'
  }, [])
  const retryButton = useRef<HTMLButtonElement | null>(null)
  const focusPendingProjects = useCallback(() => {
    // Unfold the stacked section even if discovery never produces a row.
    const retry = retryButton.current
    pendingFocus.current = retry ? null : startupPending ? 'startup' : 'list'
    if (retry || !tabbedSections) {
      focusProjects(() => retry)
    }
  }, [startupPending, tabbedSections])
  const setRetryButton = useCallback(
    (button: HTMLButtonElement | null) => {
      retryButton.current = button
      if (button && pendingFocus.current) {
        focusPendingProjects()
      }
    },
    [focusPendingProjects]
  )
  const showStartupLoading = startupPending && !secondaryWindow
  const showLoading =
    visible && (showStartupLoading || viewportPending === true || fallbackNode || (listed && !full))
  const fallback = (
    <div
      ref={setFallbackNode}
      data-worktree-sidebar-container
      data-contextual-tour-target="workspace-list"
      className="relative min-h-0 flex-1"
    />
  )
  let body: React.ReactNode
  if (full) {
    body = (
      <RecoverableRenderErrorBoundary
        boundaryId="sidebar.worktree-list"
        surface="sidebar"
        onReset={focusAfterRetry}
        retryButtonRef={setRetryButton}
        compact
        className="min-h-0 flex-1"
      >
        <Full.WithFallback
          {...listProps}
          recoveryEnabled={visible}
          onViewportPendingChange={handleViewportPendingChange}
          onRevealReady={releaseReveal}
          fallback={fallback}
        />
      </RecoverableRenderErrorBoundary>
    )
  } else if (listed) {
    body = fallback
  } else {
    body = <GateEmptyState pendingFocus={pendingFocus} />
  }
  return (
    <>
      {showLoading ? (
        <SidebarLoadingStatus section="workspaces" delayMs={showStartupLoading ? undefined : 350} />
      ) : null}
      <WorktreeListShortcutKeyboard
        onPendingFocus={waitingForFocus ? focusPendingProjects : undefined}
      >
        <ProjectsShortcutContext.Provider value={projectsShortcut}>
          {body}
        </ProjectsShortcutContext.Provider>
      </WorktreeListShortcutKeyboard>
    </>
  )
}
