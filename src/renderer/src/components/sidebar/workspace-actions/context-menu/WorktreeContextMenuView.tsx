import React, { useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  normalizeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceWindowClaim } from '../../../../../../shared/window-ownership/window-claims'
import type { WindowMoveDestinationsResult } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  MENU_WINDOW_DESTINATIONS_TIMEOUT_MS,
  fetchWindowMoveDestinations
} from '@/lib/workspace/ownership/window-ownership-client'
import { isEventTargetInsideCurrentTarget } from '../../workspace-card/controller/worktree-card-dom-events'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'
import {
  WORKTREE_CONTEXT_MENU_SCOPE_ATTR,
  WorktreeContextMenuPortalScope,
  isFromWorkspaceAgentRow,
  isOwnedWorktreeContextMenuPortal,
  shouldIgnoreNestedWorktreeContextMenuScope,
  shouldUseNativeContextMenu
} from './worktree-context-menu-policy'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'

const LazyWorktreeContextMenuPopup = lazyWithRetry(
  () =>
    import('./WorktreeContextMenuPopup').then((module) => ({
      default: module.WorktreeContextMenuPopup
    })),
  { reloadKey: 'worktree-context-menu-popup' }
)

export default function WorktreeContextMenuView({ model }: { model: WorktreeContextMenuModel }) {
  const {
    children,
    contextMenuOpenedAtRef,
    effectiveSelectedWorktrees,
    menuOpen,
    onContextMenuSelect,
    repo,
    scopeRef,
    setContextWorktrees,
    setDeveloperMenuRevealed,
    setMenuOpenState,
    setMenuPoint,
    suppressOpeningPointerEvent,
    worktree
  } = model
  const t = useTranslate()
  const portalScope = useId()
  const [openedFromAgentRow, setOpenedFromAgentRow] = useState(false)
  const [windowDestinations, setWindowDestinations] = useState<WindowMoveDestinationsResult | null>(
    null
  )
  const openRequestIdRef = useRef(0)
  const resolvedWorktreeHostId = useAppStore((state) =>
    getResolvedExecutionHostIdForWorktree(state, worktree.id)
  )
  const hostId =
    normalizeExecutionHostId(worktree.hostId) ??
    (repo ? getRepoExecutionHostId(repo) : null) ??
    resolvedWorktreeHostId ??
    LOCAL_EXECUTION_HOST_ID
  const workspaceClaim = useMemo<WorkspaceWindowClaim>(
    () => ({
      kind: 'workspace',
      hostId,
      workspaceKey: worktree.id,
      ...(worktree.instanceId ? { instanceId: worktree.instanceId } : {})
    }),
    [hostId, worktree.id, worktree.instanceId]
  )
  const hasOpenedPopup = useLatchedOpen(
    menuOpen || model.createGroupDialogOpen || Boolean(model.parentPicker)
  )

  function handleMenuOpenChange(open: boolean): void {
    if (!open) {
      openRequestIdRef.current += 1
      setWindowDestinations(null)
    }
    setMenuOpenState(open)
  }

  function openContextMenu(event: React.MouseEvent<HTMLDivElement>, fromPortal = false): void {
    event.preventDefault()
    contextMenuOpenedAtRef.current = Date.now()
    window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
    const nextWorktrees = fromPortal
      ? [worktree]
      : (onContextMenuSelect?.(event) ?? effectiveSelectedWorktrees)
    setDeveloperMenuRevealed(event.altKey)
    setOpenedFromAgentRow(fromPortal || isFromWorkspaceAgentRow(event.currentTarget, event.target))
    setContextWorktrees(nextWorktrees)
    const bounds = event.currentTarget.getBoundingClientRect()
    setMenuPoint({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })

    const requestId = openRequestIdRef.current + 1
    openRequestIdRef.current = requestId

    if (nextWorktrees.length > 1 || worktree.isArchived) {
      setWindowDestinations(null)
      setMenuOpenState(true)
      return
    }

    // Fetch O1 destinations before opening so the menu renders at its final height with no shift; time out so a busy main never blocks the menu.
    void fetchWindowMoveDestinations(workspaceClaim, {
      timeoutMs: MENU_WINDOW_DESTINATIONS_TIMEOUT_MS
    })
      .then((result) => {
        if (openRequestIdRef.current !== requestId) {
          return
        }
        setWindowDestinations(result)
        setMenuOpenState(true)
      })
      .catch((error: unknown) => {
        if (openRequestIdRef.current !== requestId) {
          return
        }
        toast.error(
          error instanceof Error
            ? error.message
            : t('sidebar.windowMenu.destinationsFailed', 'Could not load window actions.')
        )
        setWindowDestinations(null)
        setMenuOpenState(true)
      })
  }

  return (
    <div
      ref={scopeRef}
      className="relative"
      {...{ [WORKTREE_CONTEXT_MENU_SCOPE_ATTR]: 'worktree' }}
      onContextMenuCapture={(event) => {
        if (
          !isEventTargetInsideCurrentTarget(event.currentTarget, event.target) ||
          shouldUseNativeContextMenu(event.target) ||
          shouldIgnoreNestedWorktreeContextMenuScope(event.currentTarget, event.target)
        ) {
          return
        }
        openContextMenu(event)
      }}
      onContextMenu={(event) => {
        // Portaled rows let the hover's selected-text Copy handler capture first.
        if (
          !event.defaultPrevented &&
          isOwnedWorktreeContextMenuPortal(event.target, portalScope)
        ) {
          event.stopPropagation()
          openContextMenu(event, true)
        }
      }}
      onClickCapture={(event) => {
        suppressOpeningPointerEvent(event)
      }}
    >
      <WorktreeContextMenuPortalScope.Provider value={portalScope}>
        {children}
      </WorktreeContextMenuPortalScope.Provider>
      {hasOpenedPopup ? (
        <React.Suspense fallback={null}>
          <LazyWorktreeContextMenuPopup
            model={model}
            openedFromAgentRow={openedFromAgentRow}
            workspaceClaim={workspaceClaim}
            windowDestinations={windowDestinations}
            onMenuOpenChange={handleMenuOpenChange}
          />
        </React.Suspense>
      ) : null}
    </div>
  )
}
