import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { SidebarLoadingStatus } from '@/components/sidebar/SidebarLoadingStatus'
import {
  isSecondaryAppWindow,
  useCurrentWindowProjectScope
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { useHeldWorkspaceRevealRequest } from '../navigation/use-workspace-reveal-body-redirect'
import { SidebarWorktreeListEmptyState } from './EmptyState'
import { useSidebarWorktreeFilters } from './use-filters'
import { setVisibleWorktreeShortcutTargets } from './visible-worktrees'
import type { WorktreeListProps } from './WorktreeList'
import { WorktreeListChunk as Full, preloadWorktreeList } from './worktree-list-chunks'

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
  const { hasFilters, clearFilters } = useSidebarWorktreeFilters()
  const projectWindowScope = useCurrentWindowProjectScope()
  // Sticky: the full list owns its dialogs and selection, so it never unmounts back to the gate.
  const [full, setFull] = useState(Full.isLoaded)
  const [viewportPending, setViewportPending] = useState(false)
  const [awaitingChunk, setAwaitingChunk] = useState(false)
  const visibleRef = useRef(visible)
  const restoreFocusIndexRef = useRef<number | null>(null)

  useLayoutEffect(() => {
    visibleRef.current = visible
  }, [visible])

  // Runs before paint, so a warm swap shows no frame of the empty state beside new rows.
  useLayoutEffect(() => {
    if (full || !listed) {
      return
    }
    if (Full.isLoaded()) {
      restoreFocusIndexRef.current = getFocusedEmptyStateButtonIndex()
      setFull(true)
      return
    }
    let cancelled = false
    preloadWorktreeList()
    void Full.load(() => !cancelled && visibleRef.current).then(
      () => {
        if (!cancelled) {
          restoreFocusIndexRef.current = getFocusedEmptyStateButtonIndex()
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
    const index = restoreFocusIndexRef.current
    if (!full || index === null) {
      return
    }
    restoreFocusIndexRef.current = null
    const container = document.querySelector(LIST_CONTAINER_SELECTOR)
    // Only the same empty state keeps button order; rows would put an unrelated button at that index.
    if (!container || container.querySelector('[data-worktree-sidebar]')) {
      return
    }
    const next = container.querySelectorAll('button')[index]
    if (next && document.activeElement !== next) {
      next.focus({ preventScroll: true })
    }
  }, [full])

  // The mounted list publishes its rendered order; an empty one has none to cycle. While rows
  // load, stay null so shortcuts fall back to the store's order.
  useLayoutEffect(() => {
    if (full || listed) {
      return
    }
    setVisibleWorktreeShortcutTargets([])
    return () => setVisibleWorktreeShortcutTargets(null)
  }, [full, listed])

  // The full list owns reveal/rename; hold requests that arrive while its chunk loads.
  useHeldWorkspaceRevealRequest(listed && !full)

  useEffect(() => {
    if (listed || startupCompleted) {
      writeListedHint(listed)
    }
  }, [listed, startupCompleted])

  const showAwaitingChunk = useCallback((shown: boolean) => setAwaitingChunk(shown), [])
  const pending =
    (!startupCompleted && !isSecondaryAppWindow()) ||
    viewportPending ||
    awaitingChunk ||
    (listed && !full)
  let body: React.ReactNode
  if (full) {
    body = (
      <RecoverableRenderErrorBoundary
        boundaryId="sidebar.worktree-list"
        surface="sidebar"
        compact
        className="min-h-0 flex-1"
      >
        <Full.WithFallback
          {...props}
          recoveryEnabled={visible}
          onViewportPendingChange={setViewportPending}
          fallback={<PendingListBody onShown={showAwaitingChunk} />}
        />
      </RecoverableRenderErrorBoundary>
    )
  } else if (listed) {
    body = <PendingListBody onShown={showAwaitingChunk} />
  } else {
    body = (
      <SidebarWorktreeListEmptyState
        hasFilters={hasFilters}
        onClearFilters={clearFilters}
        projectWindowScope={projectWindowScope}
      />
    )
  }
  return (
    <>
      {visible && pending ? <SidebarLoadingStatus section="workspaces" /> : null}
      {body}
    </>
  )
}
