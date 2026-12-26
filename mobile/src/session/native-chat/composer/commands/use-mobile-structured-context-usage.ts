import { useMemo } from 'react'
import type { AgentSessionContextUsage } from '../../../../../../src/shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionOptionsResult } from '../../../../../../src/shared/agent-session/options/protocol/agent-session-options-result'
import { selectStructuredAgentSessionContextUsage } from '../../../../../../src/shared/agent-session/conversation-context/structured-agent-session-context-usage'
import {
  summarizeContextUsage,
  type NativeChatContextUsageSummary
} from '../../../../../../src/shared/native-chat/native-chat-context-usage-summary'

/** The chat's context readout, from desktop's rule; an older host's missing answer leaves the loaded window's facts. */
export function useMobileStructuredContextUsage(
  state: {
    items: readonly AgentJournalRenderItem[]
    epoch: string | null
    liveContextUsage?: AgentSessionContextUsage | null
  },
  support: AgentSessionOptionsResult['contextUsage']
): NativeChatContextUsageSummary | null {
  return useMemo(() => {
    const usage = selectStructuredAgentSessionContextUsage(
      state.items,
      support,
      state.epoch,
      state.liveContextUsage
    )
    // This mobile surface only renders context occupancy. Spend alone cannot establish headroom.
    return usage && !usage.spendOnly ? summarizeContextUsage(usage) : null
  }, [state.items, support, state.epoch, state.liveContextUsage])
}
