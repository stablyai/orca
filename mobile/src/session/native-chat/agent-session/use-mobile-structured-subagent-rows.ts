import { useMemo } from 'react'
import type { AgentType } from '../../../../../src/shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  mobileNativeChatChildRowGroups,
  projectMobileNativeChatScopeRows
} from '../transcript/projection/mobile-native-chat-subagent-scope'

/** Each subagent's projected rows, derived from the same live journal the conversation reads. */
export function useMobileStructuredSubagentRows(
  agent: string | null,
  messages: readonly NativeChatMessage[],
  journal?: NativeChatTurnJournal | null
): ReadonlyMap<string, readonly NativeChatMessage[]> {
  return useMemo(() => {
    if (!agent) {
      return new Map<string, readonly NativeChatMessage[]>()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the session's agent is a provider id from the host's own tab.
    const provider = agent as AgentType
    return new Map(
      Array.from(mobileNativeChatChildRowGroups(messages).keys()).map((agentId) => [
        agentId,
        projectMobileNativeChatScopeRows(messages, provider, agentId, journal)
      ])
    )
  }, [agent, messages, journal])
}
