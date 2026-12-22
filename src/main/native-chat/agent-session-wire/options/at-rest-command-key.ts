import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionPinnedLaunchDirectory } from '../../../runtime/agent-session/records/agent-session-record-launch-directory'
import {
  AGENT_PROFILE_OPTION_ID,
  agentChatProfile
} from '../../../../shared/agent-launch/profiles/agent-profiles'

export function atRestCommandKey(
  record: Pick<
    AgentSessionRecord,
    'provider' | 'accountHome' | 'location' | 'options' | 'launchDirectory'
  >,
  resolvesAccountHome: boolean
): string {
  return JSON.stringify([
    record.provider,
    // A selected account changes through retireContext, not per chat.
    resolvesAccountHome ? null : record.accountHome,
    record.location.workspaceId,
    agentSessionPinnedLaunchDirectory(record),
    agentChatProfile(record.provider, record.options?.[AGENT_PROFILE_OPTION_ID])
  ])
}
