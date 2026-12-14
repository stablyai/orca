import React, { useEffect, useId, useRef, useState } from 'react'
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
  fetchWindowMoveDestinations,
  getImmediateSingleWindowMoveDestinations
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
import { AgentRowMenuTargetContext, type AgentRowMenuTarget } from './agent-row-menu-target'

const AGENT_ROW_MENU_OPEN_ATTR = 'data-agent-row-menu-open'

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
  const [openedWorkspaceClaim, setOpenedWorkspaceClaim] = useState<WorkspaceWindowClaim | null>(
    null
  )
  const [windowDestinations, setWindowDestinations] = useState<WindowMoveDestinationsResult | null>(
    null
  )
  const openRequestIdRef = useRef(0)
  // Match by event (capture and portal opens order the report differently); outlives close for focus return.
  const [openEvent, setOpenEvent] = useState<Event | null>(null)
  const [reportedRow, reportAgentRow] = useState<AgentRowMenuTarget | null>(null)
  const matchedRow = reportedRow?.event === openEvent ? reportedRow : null
  const agentRow = menuOpen ? matchedRow : null
  useEffect(() => {
    const row = agentRow?.element
    row?.setAttribute(AGENT_ROW_MENU_OPEN_ATTR, '')
    return () => row?.removeAttribute(AGENT_ROW_MENU_OPEN_ATTR)
  }, [agentRow])
  const hasOpenedPopup = useLatchedOpen(
    menuOpen || model.createGroupDialogOpen || Boolean(model.parentPicker)
  )

  useEffect(() => {
    if (!menuOpen) {
      openRequestIdRef.current += 1
    }
  }, [menuOpen])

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
    setOpenEvent(event.nativeEvent)
    setContextWorktrees(nextWorktrees)
    const bounds = event.currentTarget.getBoundingClientRect()
    setMenuPoint({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })

    const requestId = openRequestIdRef.current + 1
    openRequestIdRef.current = requestId

    if (nextWorktrees.length > 1 || worktree.isArchived) {
      setOpenedWorkspaceClaim(null)
      setWindowDestinations(null)
      setMenuOpenState(true)
      return
    }

    const hostId =
      normalizeExecutionHostId(worktree.hostId) ??
      (repo ? getRepoExecutionHostId(repo) : null) ??
      getResolvedExecutionHostIdForWorktree(useAppStore.getState(), worktree.id) ??
      LOCAL_EXECUTION_HOST_ID
    const workspaceClaim: WorkspaceWindowClaim = {
      kind: 'workspace',
      hostId,
      workspaceKey: worktree.id,
      ...(worktree.instanceId ? { instanceId: worktree.instanceId } : {})
    }
    setOpenedWorkspaceClaim(workspaceClaim)

    const immediate = getImmediateSingleWindowMoveDestinations(workspaceClaim)
    setWindowDestinations(immediate)
    setMenuOpenState(true)
    if (immediate !== null) {
      return
    }

    void fetchWindowMoveDestinations(workspaceClaim)
      .then((result) => {
        if (openRequestIdRef.current !== requestId) {
          return
        }
        setWindowDestinations(result)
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
      })
  }

  return (
    <div
      ref={scopeRef}
      className="relative"
      data-agent-row-menu-scope={agentRow ? '' : undefined}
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
        <AgentRowMenuTargetContext.Provider value={reportAgentRow}>
          {children}
        </AgentRowMenuTargetContext.Provider>
      </WorktreeContextMenuPortalScope.Provider>
      {hasOpenedPopup ? (
        <React.Suspense fallback={null}>
          <LazyWorktreeContextMenuPopup
            model={model}
            openedFromAgentRow={openedFromAgentRow}
            agentRow={matchedRow}
            // Keyboard-opened contextmenu events carry no pointer type.
            openedFromKeyboard={openEvent instanceof PointerEvent && openEvent.pointerType === ''}
            workspaceClaim={openedWorkspaceClaim}
            windowDestinations={windowDestinations}
            onMenuOpenChange={handleMenuOpenChange}
          />
        </React.Suspense>
      ) : null}
    </div>
  )
}
