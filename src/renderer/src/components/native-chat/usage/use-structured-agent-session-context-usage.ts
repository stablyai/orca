import { useMemo } from 'react'
import type { AgentSessionContextUsage } from '../../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionOptionsResult } from '../../../../../shared/agent-session/options/protocol/agent-session-options-result'
import {
  selectStructuredAgentContextUsagePending,
  selectStructuredAgentSessionContextUsage,
  type StructuredAgentContextUsage
} from '../../../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'

/** Older hosts send no whole-journal answer, which leaves the loaded window's facts unchanged.
 *  `pending`: a compaction or model change voided the last reading. */
export function useStructuredAgentSessionContextUsage(
  source: {
    journalItems: readonly AgentJournalRenderItem[]
    liveContextUsage?: AgentSessionContextUsage | null
  },
  support: AgentSessionOptionsResult['contextUsage'],
  journalEpoch?: string | null
): StructuredAgentContextUsage | 'pending' | null {
  // Usage never reads reply text, so a streaming reply keeps the memo.
  const rows = rowsBesideStreamedText(source.journalItems)
  return useMemo(() => {
    const resolved = selectStructuredAgentSessionContextUsage(
      rows,
      support,
      journalEpoch,
      source.liveContextUsage
    )
    if (
      resolved ||
      !selectStructuredAgentContextUsagePending(
        rows,
        support,
        journalEpoch,
        source.liveContextUsage
      )
    ) {
      return resolved
    }
    return 'pending'
  }, [rows, support, journalEpoch, source.liveContextUsage])
}
