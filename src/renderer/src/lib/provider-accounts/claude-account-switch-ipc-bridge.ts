import { warnRunningClaudeSessionsUnchecked } from './claude-account-switch-prompt'
import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'

export function registerClaudeAccountSwitchIpcBridge(unsubs: (() => void)[]): void {
  const subscribe = window.api.claudeAccounts?.onSelectedElsewhere
  if (!subscribe) {
    return
  }
  // Session moves load on the first switch made elsewhere; queued switches keep arrival order.
  const sessions = createLazyEventBridge(
    () => import('./claude-account-switch-sessions'),
    'claude-account-switch-sessions'
  )
  unsubs.push(
    subscribe((change) =>
      sessions.runConsumed(
        ({ handleRunningClaudeSessionsAfterSwitch }) =>
          handleRunningClaudeSessionsAfterSwitch({
            owner: { kind: 'local' },
            ...change,
            madeElsewhere: true
          }),
        () => warnRunningClaudeSessionsUnchecked({ owner: { kind: 'local' }, madeElsewhere: true })
      )
    ),
    sessions.dispose
  )
}
