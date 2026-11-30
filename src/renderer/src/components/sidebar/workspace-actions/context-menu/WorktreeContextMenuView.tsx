import React, { useId } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { isEventTargetInsideCurrentTarget } from '../../workspace-card/controller/worktree-card-dom-events'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'
import {
  WORKTREE_CONTEXT_MENU_SCOPE_ATTR,
  WorktreeContextMenuPortalScope,
  isOwnedWorktreeContextMenuPortal,
  shouldIgnoreNestedWorktreeContextMenuScope,
  shouldUseNativeContextMenu
} from './worktree-context-menu-policy'
import { AgentRowMenuContext } from '../agent-row-menu/agent-row-menu-context'
import { isAgentRowMenuTarget } from '../agent-row-menu/agent-row-menu-dom'
import { useAgentRowMenu } from '../agent-row-menu/use-agent-row-menu'

const LazyWorktreeContextMenuPopup = lazyWithRetry(
  () =>
    import('./WorktreeContextMenuPopup').then((module) => ({
      default: module.WorktreeContextMenuPopup
    })),
  { reloadKey: 'worktree-context-menu-popup' }
)

export default function WorktreeContextMenuView({ model }: { model: WorktreeContextMenuModel }) {
  const { children, menuOpen, scopeRef, suppressOpeningPointerEvent } = model
  // The agent menu state lives here so rows get a stable controller before the popup ever loads.
  const agentMenu = useAgentRowMenu(model)
  const portalScope = useId()
  const hasOpenedPopup = useLatchedOpen(
    menuOpen || model.createGroupDialogOpen || Boolean(model.parentPicker)
  )
  return (
    <div
      ref={scopeRef}
      className="relative"
      {...{ [WORKTREE_CONTEXT_MENU_SCOPE_ATTR]: 'worktree' }}
      onContextMenuCapture={(event) => {
        if (
          !isEventTargetInsideCurrentTarget(event.currentTarget, event.target) ||
          shouldUseNativeContextMenu(event.target) ||
          shouldIgnoreNestedWorktreeContextMenuScope(event.currentTarget, event.target) ||
          // Marked agent rows open their own menu (or fall back to this one) from their handler.
          isAgentRowMenuTarget(event.target)
        ) {
          return
        }
        agentMenu.openMenu({ event, anchor: 'pointer', agent: null })
      }}
      onContextMenu={(event) => {
        // The hover card handles selected-text Copy before its agent rows fall back to this menu.
        if (
          !event.defaultPrevented &&
          isOwnedWorktreeContextMenuPortal(event.target, portalScope)
        ) {
          event.stopPropagation()
          agentMenu.openMenu({ event, anchor: 'pointer', agent: null, fromPortal: true })
        }
      }}
      onClickCapture={(event) => {
        suppressOpeningPointerEvent(event)
      }}
    >
      <WorktreeContextMenuPortalScope value={portalScope}>
        <AgentRowMenuContext value={agentMenu.controller}>{children}</AgentRowMenuContext>
      </WorktreeContextMenuPortalScope>
      {hasOpenedPopup ? (
        <React.Suspense fallback={null}>
          <LazyWorktreeContextMenuPopup model={model} agentMenu={agentMenu} />
        </React.Suspense>
      ) : null}
    </div>
  )
}
