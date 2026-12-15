import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { ResolvedLaunchAccount } from '../../../shared/agent-accounts/launch-account-ref'
import { resolveLaunchAccount, type LaunchAccountSettings } from './launch-account-resolution'

/** Which account a Claude native chat launches under, asked for every chat (plain workspace chats,
 *  bot chats and workers alike). Null follows the host's selection. */
export function claudeRequestedAccountResolver(
  settings: () => LaunchAccountSettings
): (record: AgentSessionRecord) => Promise<ResolvedLaunchAccount | null> {
  return (record) =>
    resolveLaunchAccount(
      { agent: record.provider, workspaceId: record.location.workspaceId },
      settings(),
      settings
    )
}
