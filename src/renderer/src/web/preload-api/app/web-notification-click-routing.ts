import type { NotificationDispatchRequest } from '../../../../../shared/notifications/notification-settings-types'
import { resolveNotificationClickRoute } from '../../../../../shared/notifications/notification-click-route'
import {
  dispatchWebActivateWorktree,
  dispatchWebFocusEditorTab,
  dispatchWebFocusTerminal
} from '../preferences/web-ui-routing-events'

export function handleWebNotificationClick(request: NotificationDispatchRequest): void {
  const route = resolveNotificationClickRoute(
    request.worktreeId,
    request.paneKey,
    request.surface === 'agent-session'
  )
  if (!route) {
    if (request.worktreeId && !request.paneKey) {
      dispatchWebActivateWorktree({ worktreeId: request.worktreeId })
    }
    return
  }
  if (!route.paneTarget) {
    dispatchWebActivateWorktree({
      worktreeId: route.worktreeId,
      ...(route.repoId ? { repoId: route.repoId } : {})
    })
    return
  }
  if (route.isChat) {
    dispatchWebFocusEditorTab({
      tabId: route.paneTarget.tabId,
      worktreeId: route.worktreeId,
      ...(route.paneKey ? { paneKey: route.paneKey } : {}),
      userInitiated: true
    })
    return
  }
  dispatchWebFocusTerminal({
    tabId: route.paneTarget.tabId,
    worktreeId: route.worktreeId,
    leafId: route.paneTarget.leafId,
    ...(request.paneKey ? { ackPaneKeyOnSuccess: request.paneKey } : {}),
    flashFocusedPane: true,
    scrollToBottomIfOutputSinceLastView: true
  })
}
