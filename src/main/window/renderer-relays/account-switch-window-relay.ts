import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'

/** Account switches made elsewhere, and the Claude Ask they leave, reach every window. */
export function accountSwitchWindowNotices(routing: {
  sendToAllFull: (channel: string, payload: unknown) => unknown
}): Pick<RuntimeNotifier, 'accountSelectedElsewhere' | 'claudeHostAskChanged'> {
  return {
    accountSelectedElsewhere: (agent, change) =>
      routing.sendToAllFull(`${agent}Accounts:selectedElsewhere`, change),
    claudeHostAskChanged: (notice) => routing.sendToAllFull('claudeAccounts:hostAskChanged', notice)
  }
}
