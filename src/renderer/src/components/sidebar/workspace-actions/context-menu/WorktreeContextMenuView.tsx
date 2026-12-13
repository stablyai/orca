import React, { useEffect, useId, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { prefetchCloudWorkspaceRecord } from '@/components/orca-cloud/use-cloud-workspace-record'
import { useIsCloudHostRow, usePrimeCloudRowBindings } from '@/lib/orca-cloud/cloud-host-rows'
import { usePrimeCloudEnvironmentIds } from '@/lib/cloud-remote-desktop/cloud-environment-ids'
import { getWorktreeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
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
    scopeRef,
    setContextWorktrees,
    setDeveloperMenuRevealed,
    setMenuOpenState,
    setMenuPoint,
    repo,
    suppressOpeningPointerEvent,
    worktree
  } = model
  usePrimeCloudEnvironmentIds()
  usePrimeCloudRowBindings()
  // Paired rows too: a workspace opened here but created elsewhere is still cloud.
  const isCloud = useIsCloudHostRow(worktree)
  const portalScope = useId()
  const [openedFromAgentRow, setOpenedFromAgentRow] = useState(false)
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

  function openContextMenu(event: React.MouseEvent<HTMLDivElement>, fromPortal = false): void {
    event.preventDefault()
    contextMenuOpenedAtRef.current = Date.now()
    window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
    setDeveloperMenuRevealed(event.altKey)
    setOpenedFromAgentRow(fromPortal || isFromWorkspaceAgentRow(event.currentTarget, event.target))
    setOpenEvent(event.nativeEvent)
    setContextWorktrees(
      fromPortal ? [worktree] : (onContextMenuSelect?.(event) ?? effectiveSelectedWorktrees)
    )
    const bounds = event.currentTarget.getBoundingClientRect()
    setMenuPoint({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })
    setMenuOpenState(true)
  }

  return (
    <div
      ref={scopeRef}
      className="relative"
      data-agent-row-menu-scope={agentRow ? '' : undefined}
      {...{ [WORKTREE_CONTEXT_MENU_SCOPE_ATTR]: 'worktree' }}
      // The cloud menu's Share and link rows need the team's record: fetch it while the pointer is
      // on the row, so it's there when the menu opens (cached; a fresh one isn't fetched again).
      onPointerEnter={
        isCloud
          ? () =>
              void prefetchCloudWorkspaceRecord(
                worktree.id,
                getWorktreeExecutionHostId(worktree, repo ?? undefined)
              )
          : undefined
      }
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
          />
        </React.Suspense>
      ) : null}
    </div>
  )
}
