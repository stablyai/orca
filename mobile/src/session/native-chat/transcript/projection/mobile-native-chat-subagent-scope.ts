import { agentJournalItemSubagentId } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-producer'
import type { AgentType } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import {
  isSubagentGroupBlock,
  type NativeChatMessage,
  type NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { foldSubagentItems } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-items'
import { prepareNativeChatMessages } from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-message-preparation'
import {
  foldToolMessages,
  isUndrawnProviderFrameMessage
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-fold'
import { finishMobileNativeChatMessages } from './mobile-native-chat-render-data'

/** The subagent a row belongs to, or null for the session's own agent. */
export function mobileNativeChatMessageAgentId(message: NativeChatMessage): string | null {
  return agentJournalItemSubagentId(message)
}

/** Whether a child's projected rows give the sheet something to draw, or a retained terminal
 *  reply/summary stands in for them; a child without either counts as unavailable. */
export function mobileNativeChatSubagentHasDrawableRows(
  projected: readonly NativeChatMessage[],
  entry: NativeChatSubagentEntry | undefined
): boolean {
  // Contract stub (T05); T08 replaces this body.
  void entry
  return projected.length > 0
}

/** Every subagent the folded conversation names, plus any the child rows themselves name. */
export function mobileNativeChatSubagentEntries(
  conversation: readonly NativeChatMessage[],
  childRows: ReadonlyMap<string, readonly NativeChatMessage[]>
): ReadonlyMap<string, NativeChatSubagentEntry> {
  const entries = new Map<string, NativeChatSubagentEntry>()
  const take = (rows: readonly NativeChatMessage[]) => {
    for (const message of rows) {
      for (const block of message.blocks) {
        if (isSubagentGroupBlock(block)) {
          for (const agent of block.agents) {
            if (!entries.has(agent.id)) {
              entries.set(agent.id, agent)
            }
          }
        } else if (block.type === 'subagent' && !entries.has(block.id)) {
          entries.set(block.id, block)
        }
      }
    }
  }
  take(conversation)
  for (const rows of childRows.values()) {
    take(rows)
  }
  return entries
}

/** The subagent that spawned this one, when its rows are loaded; null for the session's own agent. */
export function mobileNativeChatSubagentParent(
  agentId: string,
  childRows: ReadonlyMap<string, readonly NativeChatMessage[]>
): string | null {
  const parent = childRows.get(agentId)?.[0]?.parentAgentId
  return parent !== undefined && parent !== agentId && childRows.has(parent) ? parent : null
}

/** The spawn chain down to a subagent, outermost first; a loop stops at the first repeat. */
export function mobileNativeChatSubagentChain(
  agentId: string,
  childRows: ReadonlyMap<string, readonly NativeChatMessage[]>
): readonly string[] {
  const chain = [agentId]
  for (
    let parent = mobileNativeChatSubagentParent(agentId, childRows);
    parent !== null && !chain.includes(parent);
    parent = mobileNativeChatSubagentParent(parent, childRows)
  ) {
    chain.unshift(parent)
  }
  return chain
}

/**
 * Project one scope's rows from the raw stream: the conversation (agentId null) or one
 * subagent's own rows, through the same folds either way.
 */
export function projectMobileNativeChatScopeRows(
  messages: readonly NativeChatMessage[],
  agent: AgentType,
  agentId: string | null
): NativeChatMessage[] {
  return finishMobileNativeChatMessages(
    foldToolMessages(
      foldSubagentItems(
        prepareNativeChatMessages(
          messages.filter(
            (message) =>
              !isUndrawnProviderFrameMessage(message) &&
              mobileNativeChatMessageAgentId(message) === agentId
          ),
          agent
        )
      )
    )
  )
}

/** Group the raw stream's rows by the subagent that produced them, without projecting. */
export function mobileNativeChatChildRowGroups(
  messages: readonly NativeChatMessage[]
): ReadonlyMap<string, readonly NativeChatMessage[]> {
  const byAgent = new Map<string, NativeChatMessage[]>()
  for (const message of messages) {
    const agentId = mobileNativeChatMessageAgentId(message)
    if (agentId === null) {
      continue
    }
    const rows = byAgent.get(agentId)
    if (rows) {
      rows.push(message)
    } else {
      byAgent.set(agentId, [message])
    }
  }
  return byAgent
}
