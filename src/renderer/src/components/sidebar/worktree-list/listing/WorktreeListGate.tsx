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
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { WorktreeListShortcutKeyboard } from '../navigation/WorktreeListShortcutKeyboard'
import { focusProjects } from '../navigation/focus-workspace-surface'
import { useHeldWorkspaceRevealRequest } from '../navigation/use-workspace-reveal-body-redirect'
import { SidebarWorktreeListEmptyState } from './EmptyState'
import { useSidebarListFilters } from './use-sidebar-list-filters'
import { setVisibleWorktreeShortcutTargets } from './visible-worktrees'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { WorktreeListChunk as Full, preloadWorktreeList } from './worktree-list-chunks'

export type WorktreeListProps = {
  visible: boolean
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

// Popped-out windows always hold a project.
if (isSecondaryAppWindow() || readListedHint()) {
  preloadWorktreeList()
}

const LIST_CONTAINER_SELECTOR = '[data-worktree-sidebar-container]'

function getFocusedEmptyStateButtonIndex(): number | null {
  const active = document.activeElement
  if (!(active instanceof HTMLButtonElement)) {
    return null
  }
  const container = active.closest(LIST_CONTAINER_SELECTOR)
  if (!container) {
    return null
  }
  const index = Array.from(container.querySelectorAll('button')).indexOf(active)
  return index === -1 ? null : index
}

// Same box as the empty state, without its copy: rows are coming.
function PendingListBody({ onShown }: { onShown: (shown: boolean) => void }): React.JSX.Element {
  useLayoutEffect(() => {
    onShown(true)
    return () => onShown(false)
  }, [onShown])
  return (
    <div
      data-worktree-sidebar-container
      data-contextual-tour-target="workspace-list"
      className="relative min-h-0 flex-1"
    />
  )
}

function GateEmptyState({
  onUnmountFocus
}: {
  onUnmountFocus: (index: number | null) => void
}): React.JSX.Element {
  const { hasFilters, clearFilters } = useSidebarListFilters()
  const projectWindowScope = useCurrentWindowProjectScope()
  // Layout cleanup runs before React detaches the node, while its button still holds focus.
  useLayoutEffect(() => () => onUnmountFocus(getFocusedEmptyStateButtonIndex()), [onUnmountFocus])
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
  const { visible } = props
  const listed = useAppStoreFields(
    ['repos', 'projectGroups', 'folderWorkspaces'],
    (s) => s.repos.length > 0 || s.projectGroups.length > 0 || selectFolderWorkspaces(s).length > 0
  )
  const startupCompleted = useAppStoreKey('startupWorktreeRefreshCompleted')
  // Sticky: the full list owns its dialogs and selection, so it never unmounts back to the gate.
  const [full, setFull] = useState(Full.isLoaded)
  const [viewportPending, setViewportPending] = useState<boolean | null>(null)
  const mounted = viewportPending !== null
  const waiting = (listed || full) && !mounted
  const [awaitingChunk, setAwaitingChunk] = useState(false)
  const visibleRef = useRef(visible)
  const pendingFocus = useRef<number | 'list' | null>(null)

  useLayoutEffect(() => {
    visibleRef.current = visible
  }, [visible])

  // Runs before paint, so a warm swap shows no frame of the empty state beside new rows.
  useLayoutEffect(() => {
    if (full || !listed) {
      return
    }
    if (Full.isLoaded()) {
      setFull(true)
      return
    }
    let cancelled = false
    preloadWorktreeList()
    void Full.load(() => !cancelled && visibleRef.current).then(
      () => {
        if (!cancelled) {
          setFull(true)
        }
      },
      () => {
        if (!cancelled) {
          setFull(true)
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [full, listed])

  useLayoutEffect(() => {
    if (!waiting) {
      return
    }
    const cancel = (): void => {
      pendingFocus.current = null
    }
    document.addEventListener('pointerdown', cancel, true)
    document.addEventListener('focusin', cancel, true)
    addAppKeyListener('keydown', cancel, { first: true })
    return () => {
      document.removeEventListener('pointerdown', cancel, true)
      document.removeEventListener('focusin', cancel, true)
      removeAppKeyListener('keydown', cancel)
    }
  }, [waiting])

  useLayoutEffect(() => {
    if (waiting) {
      return
    }
    const focus = pendingFocus.current
    pendingFocus.current = null
    if (!mounted || focus === null) {
      return
    }
    const container = document.querySelector(LIST_CONTAINER_SELECTOR)
    const list = container?.querySelector<HTMLElement>('[data-worktree-sidebar]')
    if (focus === 'list') {
      // Focusing the list would cancel a replayed rename before its row can take focus.
      if (!useAppStore.getState().pendingRevealWorktree?.beginRename) {
        focusProjects(() => list ?? null)
      }
    } else if (container && !list && document.activeElement === document.body) {
      container.querySelectorAll('button')[focus]?.focus({ preventScroll: true })
    }
  }, [mounted, waiting])

  // Only the empty state publishes no targets. Pending digit shortcuts derive rows from the store.
  useLayoutEffect(() => {
    if (full || listed) {
      return
    }
    setVisibleWorktreeShortcutTargets([])
    return () => setVisibleWorktreeShortcutTargets(null)
  }, [full, listed])

  const releaseReveal = useHeldWorkspaceRevealRequest(waiting ? 'projects' : null)

  useEffect(() => {
    if (listed || startupCompleted) {
      writeListedHint(listed)
    }
  }, [listed, startupCompleted])

  const focusWhenReady = useCallback(() => {
    pendingFocus.current = 'list'
  }, [])
  const retryButton = useRef<HTMLButtonElement | null>(null)
  const focusPendingProjects = useCallback(() => {
    // A folded Retry screen cannot recover until the user can reach its button.
    if (retryButton.current) {
      pendingFocus.current = null
      focusProjects(() => retryButton.current)
    } else {
      focusWhenReady()
    }
  }, [focusWhenReady])
  const setRetryButton = useCallback(
    (button: HTMLButtonElement | null) => {
      retryButton.current = button
      if (button && pendingFocus.current === 'list') {
        focusPendingProjects()
      }
    },
    [focusPendingProjects]
  )
  const captureEmptyStateFocus = useCallback((index: number | null) => {
    pendingFocus.current = index
  }, [])
  const pending =
    (!startupCompleted && !isSecondaryAppWindow()) ||
    viewportPending ||
    awaitingChunk ||
    (listed && !full)
  const fallback = <PendingListBody onShown={setAwaitingChunk} />
  let body: React.ReactNode
  if (full) {
    body = (
      <RecoverableRenderErrorBoundary
        boundaryId="sidebar.worktree-list"
        surface="sidebar"
        onReset={focusWhenReady}
        retryButtonRef={setRetryButton}
        compact
        className="min-h-0 flex-1"
      >
        <Full.WithFallback
          {...props}
          recoveryEnabled={visible}
          onViewportPendingChange={setViewportPending}
          onRevealReady={releaseReveal}
          fallback={fallback}
        />
      </RecoverableRenderErrorBoundary>
    )
  } else if (listed) {
    body = fallback
  } else {
    body = <GateEmptyState onUnmountFocus={captureEmptyStateFocus} />
  }
  return (
    <>
      {visible && pending ? <SidebarLoadingStatus section="workspaces" /> : null}
      <WorktreeListShortcutKeyboard onPendingFocus={waiting ? focusPendingProjects : undefined}>
        {body}
      </WorktreeListShortcutKeyboard>
    </>
  )
}
