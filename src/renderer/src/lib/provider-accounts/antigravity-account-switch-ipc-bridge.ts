import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'

export function registerAntigravityAccountSwitchIpcBridge(unsubs: (() => void)[]): void {
  const subscribe = window.api.antigravityAccounts?.onSelectedElsewhere
  if (!subscribe) {
    return
  }
  // Terminal restarts load on the first switch made elsewhere; queued switches keep arrival order.
  const sessions = createLazyEventBridge(
    () => import('./antigravity-account-switch-sessions'),
    'antigravity-account-switch-sessions'
  )
  unsubs.push(
    subscribe(
      sessions.bind(({ handleRunningAntigravityTerminalsAfterSwitch }, change) => {
        void handleRunningAntigravityTerminalsAfterSwitch(change, true)
      })
    ),
    sessions.dispose
  )
}
