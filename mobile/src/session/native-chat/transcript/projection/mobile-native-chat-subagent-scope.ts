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
import { foldSubagentItems } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-items'
import { prepareNativeChatMessages } from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-message-preparation'
import {
  foldToolMessages,
  isUndrawnProviderFrameMessage
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-fold'
import { finishMobileNativeChatMessages } from './mobile-native-chat-render-data'
import type { StructuredAgentSubagentRoster } from '../../../../../../src/shared/agent-session/view/structured-agent-session-subagent-roster'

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

/** Whether a child's projected rows give the sheet something to draw, or its ending row stands
 *  in for them; a child without either counts as unavailable. */
export function mobileNativeChatSubagentHasDrawableRows(
  projected: readonly NativeChatMessage[],
  entry: NativeChatSubagentEntry | undefined
): boolean {
  return projected.some(messageDraws) || endingText(entry) !== null
}

/** The retained reply (completed) or error (failed), as desktop's ending row shows it. */
function endingText(
  entry: NativeChatSubagentEntry | undefined
): { failed: boolean; text: string } | null {
  const state = entry === undefined ? null : normalizeSubagentState(entry.state)
  const text = entry?.lastMessage?.trim()
  return (state === 'completed' || state === 'failed') && text
    ? { failed: state === 'failed', text }
    : null
}

function words(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Desktop's rule: the rows already end with the reply when the last assistant text starts with it. */
function rowsEndWith(rows: readonly NativeChatMessage[], reply: string): boolean {
  const last = rows.findLast((row) => row.role === 'assistant')
  const said = words(
    last?.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n') ?? ''
  )
  return said.length > 0 && said.startsWith(words(reply))
}

/** What the sheet draws for a child: its projected rows plus, as on desktop, a failure's error or a
 *  reply the rows do not already end with, so it draws what `mobileNativeChatSubagentHasDrawableRows` counted. */
export function mobileNativeChatSubagentSheetMessages(
  agentId: string,
  projected: readonly NativeChatMessage[],
  entry: NativeChatSubagentEntry | undefined
): readonly NativeChatMessage[] {
  const ending = endingText(entry)
  if (ending === null || (!ending.failed && rowsEndWith(projected, ending.text))) {
    return projected
  }
  const base = {
    id: `subagent-ending:${agentId}`,
    timestamp: entry?.settledAt ?? null,
    source: 'transcript'
  } as const
  // A reply reads as the child's own prose; a failure as an error notice.
  const row: NativeChatMessage = ending.failed
    ? { ...base, role: 'system', blocks: [{ type: 'text', text: ending.text, tone: 'error' }] }
    : { ...base, role: 'assistant', blocks: [{ type: 'text', text: ending.text }] }
  return [...projected, row]
}

/** Every subagent the folded conversation names, plus any the child rows themselves name, after
 *  the host roster's entries for children named before the loaded window, as on desktop. */
export function mobileNativeChatSubagentEntries(
  conversation: readonly NativeChatMessage[],
  childRows: ReadonlyMap<string, readonly NativeChatMessage[]>,
  roster?: StructuredAgentSubagentRoster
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
  const older = [...(roster ?? [])].filter(([agentId]) => !entries.has(agentId))
  return older.length === 0
    ? entries
    : new Map([...older.map(([agentId, named]) => [agentId, named.entry] as const), ...entries])
}

/** The subagent that spawned this one, when its rows are loaded; null for the session's own agent. */
function mobileNativeChatSubagentParent(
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

/** Project one child from its already-grouped rows; the sheet's rows for that child. */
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
