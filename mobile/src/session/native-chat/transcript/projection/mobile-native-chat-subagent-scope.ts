import { agentJournalItemSubagentId } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-producer'
import type { AgentType } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import {
  isSubagentGroupBlock,
  type NativeChatMessage,
  type NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import { normalizeSubagentState } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import { isAgentSessionReplyBoundary } from '../../../../../../src/shared/agent-session/journal/agent-session-reply-boundary'
import { isTaskListControlFrameMessage } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { foldAutomationRunCards } from '../../../../../../src/shared/native-chat/transcript/native-chat-transcript-projection'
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

function messageDraws(message: NativeChatMessage): boolean {
  if (isAgentSessionReplyBoundary(message) || isTaskListControlFrameMessage(message)) {
    return false
  }
  return message.blocks.some((block) => block.type !== 'text' || block.text.trim() !== '')
}

/** Whether a child's projected rows give the sheet something to draw, or a retained terminal
 *  reply/summary stands in for them; a child without either counts as unavailable. */
export function mobileNativeChatSubagentHasDrawableRows(
  projected: readonly NativeChatMessage[],
  entry: NativeChatSubagentEntry | undefined
): boolean {
  if (projected.some(messageDraws)) {
    return true
  }
  // Desktop's ending row shows the retained reply (completed) or error (failed).
  const state = entry === undefined ? null : normalizeSubagentState(entry.state)
  return (state === 'completed' || state === 'failed') && !!entry?.lastMessage?.trim()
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
 * subagent's own rows. As on desktop, only the conversation folds automation run cards, and a
 * subagent's folds split at the parent's turn boundaries.
 */
export function projectMobileNativeChatScopeRows(
  messages: readonly NativeChatMessage[],
  agent: AgentType,
  agentId: string | null,
  /** Names turns the provider resumed on its own, which no user row opens. */
  journal?: NativeChatTurnJournal | null
): NativeChatMessage[] {
  const own = messages.filter(
    (message) =>
      !isUndrawnProviderFrameMessage(message) && mobileNativeChatMessageAgentId(message) === agentId
  )
  const fold = (rows: readonly NativeChatMessage[]) => foldToolMessages(foldSubagentItems(rows))
  if (agentId === null) {
    return finishMobileNativeChatMessages(
      fold(prepareNativeChatMessages(foldAutomationRunCards(own), agent))
    )
  }
  return projectMobileNativeChatChildRows(
    own,
    agent,
    mobileNativeChatChildTurnKeys(messages, agent, journal)
  )
}

/** Turn key per message id, shared by every child: only a user row the conversation draws opens a parent turn. */
export function mobileNativeChatChildTurnKeys(
  messages: readonly NativeChatMessage[],
  agent: AgentType,
  journal?: NativeChatTurnJournal | null
): ReadonlyMap<string, string | undefined> {
  const turnStarts = new Set(
    finishMobileNativeChatMessages(
      prepareNativeChatMessages(
        messages.filter(
          (message) =>
            !isUndrawnProviderFrameMessage(message) &&
            mobileNativeChatMessageAgentId(message) === null
        ),
        agent
      )
    )
      .filter((message) => message.role === 'user')
      .map((message) => message.id)
  )
  const { turnKeys } = nativeChatTurnMembership(messages, journal, (message) =>
    turnStarts.has(message.id)
  )
  return new Map(messages.map((message, index) => [message.id, turnKeys[index]]))
}

/** Project one child from its already-grouped rows; same output as `projectMobileNativeChatScopeRows`. */
export function projectMobileNativeChatChildRows(
  group: readonly NativeChatMessage[],
  agent: AgentType,
  turnById: ReadonlyMap<string, string | undefined>
): NativeChatMessage[] {
  const own = group.filter((message) => !isUndrawnProviderFrameMessage(message))
  const prepared = prepareNativeChatMessages(own, agent)
  const fold = (rows: readonly NativeChatMessage[]) => foldToolMessages(foldSubagentItems(rows))
  const folded: NativeChatMessage[] = []
  let chunk: NativeChatMessage[] = []
  let chunkTurn: string | undefined
  for (const row of prepared) {
    const turn = turnById.get(row.id)
    if (chunk.length > 0 && turn !== chunkTurn) {
      folded.push(...fold(chunk))
      chunk = []
    }
    chunkTurn = turn
    chunk.push(row)
  }
  folded.push(...fold(chunk))
  return finishMobileNativeChatMessages(folded)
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
