import { handleRunningClaudeSessionsAfterSwitch } from '@/lib/provider-accounts/claude-account-switch-sessions'
import { reaskUnheldClaudeSessions } from '@/lib/provider-accounts/claude-account-switch-host-ask'

export function registerClaudeAccountSwitchIpcBridge(unsubs: (() => void)[]): void {
  const onHostAsk = window.api.claudeAccounts?.onHostAskChanged
  if (onHostAsk) {
    unsubs.push(onHostAsk(reaskUnheldClaudeSessions))
  }
  const subscribe = window.api.claudeAccounts?.onSelectedElsewhere
  if (!subscribe) {
    return
  }
  unsubs.push(
    subscribe((change) => {
      void handleRunningClaudeSessionsAfterSwitch({
        owner: { kind: 'local' },
        ...change,
        madeElsewhere: true
      })
    })
  )
}
