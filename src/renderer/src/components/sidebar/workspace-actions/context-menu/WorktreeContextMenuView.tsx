import React, { useEffect, useId, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { useAppStore } from '@/store/index'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  normalizeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowClaims,
  type WorkspaceWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import type { WindowMoveDestinationsResult } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  getWindowMoveDestinations,
  ownerWindowKeyOfProject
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
import { worktreeRowChatRenameTarget } from './worktree-row-chat-rename-target'
import { CHAT_PANE_ADDRESS_PREFIX } from '../../../../../../shared/agent-session/view/chat-pane-address'
import {
  isChatContextMenuPress,
  type ChatRenameTarget
} from '@/components/tab-bar/session-actions/chat-rename-target'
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
  const portalScope = useId()
  const [openedFromAgentRow, setOpenedFromAgentRow] = useState(false)
  const [chatTarget, setChatTarget] = useState<ChatRenameTarget | null>(null)
  const [openedWorkspaceClaim, setOpenedWorkspaceClaim] = useState<WorkspaceWindowClaim | null>(
    null
  )
  const [windowDestinations, setWindowDestinations] = useState<WindowMoveDestinationsResult | null>(
    null
  )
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

  function handleMenuOpenChange(open: boolean): void {
    if (!open) {
      setWindowDestinations(null)
    }
    setMenuOpenState(open)
  }

  function openContextMenu(event: React.MouseEvent<HTMLDivElement>, fromPortal = false): void {
    event.preventDefault()
    contextMenuOpenedAtRef.current = Date.now()
    window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
    setDeveloperMenuRevealed(event.altKey)
    const fromAgentRow = fromPortal || isFromWorkspaceAgentRow(event.currentTarget, event.target)
    setOpenedFromAgentRow(fromAgentRow)
    const chat =
      fromAgentRow && event.target instanceof Element
        ? worktreeRowChatRenameTarget(worktree, event.target)
        : null
    const selection = !fromPortal && !chat ? onContextMenuSelect?.(event) : undefined
    const nextWorktrees = fromPortal ? [worktree] : (selection ?? effectiveSelectedWorktrees)
    setOpenEvent(event.nativeEvent)
    setChatTarget(chat)
    setContextWorktrees(nextWorktrees)
    const bounds = event.currentTarget.getBoundingClientRect()
    setMenuPoint({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })

    if (nextWorktrees.length > 1 || worktree.isArchived) {
      setOpenedWorkspaceClaim(null)
      setWindowDestinations(null)
      setMenuOpenState(true)
      return
    }

    const state = useAppStore.getState()
    const hostId =
      normalizeExecutionHostId(worktree.hostId) ??
      (repo ? getRepoExecutionHostId(repo) : null) ??
      getResolvedExecutionHostIdForWorktree(state, worktree.id) ??
      LOCAL_EXECUTION_HOST_ID
    const workspaceClaim: WorkspaceWindowClaim = {
      kind: 'workspace',
      hostId,
      workspaceKey: worktree.id,
      ...(worktree.instanceId ? { instanceId: worktree.instanceId } : {})
    }
    const isBotHome =
      parseWorkspaceKey(worktree.id)?.type === 'folder' &&
      readHostBots(hostId).some((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === worktree.id)
    const projectOwnerKey = repo ? ownerWindowKeyOfProject(hostId, repo.id) : MAIN_WINDOW_KEY
    const enclosingProjectWindow =
      repo && projectOwnerKey !== MAIN_WINDOW_KEY
        ? { windowKey: projectOwnerKey, label: repo.displayName }
        : null
    const describeWindow = (entry: WindowClaims): string | null => {
      const primary = entry.claims[0]
      if (!primary) {
        return null
      }
      if (primary.kind === 'project') {
        const ownerRepo = state.repos.find(
          (candidate) =>
            candidate.id === primary.repoId && getRepoExecutionHostId(candidate) === primary.hostId
        )
        return ownerRepo?.displayName ?? null
      }
      if (primary.kind === 'workspace') {
        const ownerWorktree = state.getKnownWorktreeById(primary.workspaceKey, primary.hostId)
        return ownerWorktree?.displayName || null
      }
      if (primary.kind === 'bot') {
        return readHostBots(primary.hostId).find((bot) => bot.id === primary.botId)?.name ?? null
      }
      return null
    }

    setOpenedWorkspaceClaim(workspaceClaim)
    setWindowDestinations(
      getWindowMoveDestinations(workspaceClaim, {
        isBotHome,
        enclosingProjectWindow,
        describeWindow
      })
    )
    setMenuOpenState(true)
  }

  return (
    <div
      ref={scopeRef}
      className="relative"
      data-agent-row-menu-scope={agentRow ? '' : undefined}
      {...{ [WORKTREE_CONTEXT_MENU_SCOPE_ATTR]: 'worktree' }}
      onMouseDownCapture={(event) => {
        if (
          isChatContextMenuPress(event) &&
          event.target instanceof Element &&
          event.target.closest(`[data-workspace-agent-row^="${CHAT_PANE_ADDRESS_PREFIX}"]`)
        ) {
          event.preventDefault()
        }
      }}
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
            chatTarget={chatTarget}
            agentRow={matchedRow}
            // Chromium can report Shift+F10 as a mouse event with no button change.
            openedFromKeyboard={
              openEvent instanceof PointerEvent &&
              (openEvent.pointerType === '' ||
                (openEvent.pointerType === 'mouse' && openEvent.button === -1))
            }
            workspaceClaim={openedWorkspaceClaim}
            windowDestinations={windowDestinations}
            onMenuOpenChange={handleMenuOpenChange}
          />
        </React.Suspense>
      ) : null}
    </div>
  )
}
