import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import type { MenuBarActivityTarget } from '../../shared/tray/menu-bar-activity-types'
import {
  dismissWorkspaceOverlaysIn,
  openNotificationClickRoute,
  resolveNotificationClickRoute
} from '../ipc/notifications/notification-click-route'
import { routeBotOpenInMain } from '../window/ownership/bot-open-routing'
import { selectWorkspace } from '../window/ownership/workspace-selection'
import { quitTeardownStartGate } from '../startup/quit/quit-teardown-start-gate'

/** Open and focus the workspace, agent pane, floating terminal, or bot chat for a clicked menu bar row. */
export async function openMenuBarActivityTarget(target: MenuBarActivityTarget): Promise<void> {
  if (quitTeardownStartGate.hasStarted()) {
    return
  }
  if (target.kind === 'bot') {
    await routeBotOpenInMain(
      {
        hostId: target.hostId,
        homeWorkspaceKey: target.homeWorkspaceKey,
        botId: target.botId,
        target: target.sessionId ? { kind: 'chat', sessionId: target.sessionId } : { kind: 'home' }
      },
      dismissWorkspaceOverlaysIn
    )
    return
  }

  const hostId: ExecutionHostId = target.executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const identity = workspaceIdentityOf(hostId, target.worktreeId)
  if (target.paneKey) {
    const route = resolveNotificationClickRoute(
      target.worktreeId,
      target.paneKey,
      target.isChat === true
    )
    if (route) {
      await openNotificationClickRoute(route, identity)
      return
    }
  }
  await selectWorkspace(identity, {
    focus: true,
    afterSelect: dismissWorkspaceOverlaysIn
  })
}

export function triggerMenuBarActivityTarget(
  target: MenuBarActivityTarget,
  isRevealBlocked: () => boolean
): void {
  if (isRevealBlocked()) {
    return
  }
  void openMenuBarActivityTarget(target).catch((error: unknown) =>
    console.warn('[system-tray] Failed to navigate to menu bar activity item', error)
  )
}
