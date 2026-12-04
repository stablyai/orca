import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { projectionBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { nativeChatRowAgents } from '../../../../../../shared/native-chat/transcript/notices/native-chat-row-agents'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'

/** The label of the agent each row before the chat's latest switch ran under. Switch dividers never stream, so a
 *  streaming reply keeps this across its text-only revisions. */
export function useNativeChatRowAgents(messages: readonly NativeChatMessage[]) {
  const structure = projectionBesideStreamedText(messages)
  // No chat switches while switching is off, so there are no dividers to scan for.
  const released = isAgentSessionProviderSwitchReleased()
  return useMemo(
    () =>
      released
        ? new Map(
            [...nativeChatRowAgents(structure)].map(([id, agent]) => [
              id,
              structuredAgentLabel(agent)
            ])
          )
        : NO_ROW_AGENTS,
    [released, structure]
  )
}

const NO_ROW_AGENTS: ReadonlyMap<string, string> = new Map()
