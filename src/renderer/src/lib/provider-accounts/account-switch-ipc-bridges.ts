import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'
import { registerAntigravityAccountSwitchIpcBridge } from './antigravity-account-switch-ipc-bridge'
import { registerClaudeAccountSwitchIpcBridge } from './claude-account-switch-ipc-bridge'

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
      toasts.bind(({ announceAgentHeldForUnsentText }, event) =>
        announceAgentHeldForUnsentText(event)
      )
    ),
    toasts.dispose
  )
}
