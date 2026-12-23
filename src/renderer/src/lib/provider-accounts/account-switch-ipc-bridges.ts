import { useAppStore } from '@/store/index'
import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'
import { getNotificationWorkspaceLabels } from '@/attention/notification-workspace-labels'
import { registerAntigravityAccountSwitchIpcBridge } from './antigravity-account-switch-ipc-bridge'
import { registerClaudeAccountSwitchIpcBridge } from './claude-account-switch-ipc-bridge'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'

/** What main reports about account switches the window did not make itself. */
export function registerAccountSwitchIpcBridges(unsubs: (() => void)[]): void {
  registerClaudeAccountSwitchIpcBridge(unsubs)
  registerAntigravityAccountSwitchIpcBridge(unsubs)
  registerAgentHeldForUnsentTextIpcBridge(unsubs)
}

function registerAgentHeldForUnsentTextIpcBridge(unsubs: (() => void)[]): void {
  const subscribe = window.api.ui.onAgentHeldForUnsentText
  if (!subscribe) {
    return
  }
  const toasts = createLazyEventBridge(
    () => import('./account-switch-toasts'),
    'account-switch-toasts'
  )
  unsubs.push(
    subscribe(
      toasts.bind(({ announceAgentHeldForUnsentText }, { agent, worktreeId }) =>
        announceAgentHeldForUnsentText(
          tuiAgentDisplayName(agent) ?? agent,
          getNotificationWorkspaceLabels(useAppStore.getState(), worktreeId).worktreeLabel
        )
      )
    ),
    toasts.dispose
  )
}
