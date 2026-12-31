import { matchCodexHelperReplies } from './codex-history-replies'
import type { JournalHistoryItems } from '../../../native-chat/agent-session-journal/history/journal-history-items'
import { HISTORY_TOOL_CALL_TYPES } from './codex-history-source-facts'
import type { CodexHistoryHelper } from './codex-history-helper-import'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { JournalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads-types'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { continuedOutsideRecordId } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { codexRefusedPromptIdentity } from '../../structured/journal/codex-frame-row-write'
import { codexTurnLifecycleIdentity } from '../../structured/journal/codex-structured-journal-translation-turns'
import { codexCompactionKey } from '../../structured/journal/codex-structured-journal-compactions'
import {
  type CodexThreadItem,
  readCodexThreadItem,
  codexNonMessageIdentity,
  isCodexMessageItemType
} from '../../structured/items/codex-thread-item-identity'
import { readCodexJournalRecord } from '../../structured/journal/codex-structured-journal-translation-values'

type CodexHistorySource = {
  sessionId: string
  threadId: string
  unfinishedImport?: string
}

export function historyTurnIdentity(input: CodexHistorySource, turnId: string) {
  return codexTurnLifecycleIdentity(
    input.unfinishedImport === turnId ? input.threadId : input.sessionId,
    turnId
  )
}

/** Rollout import keyed messages by the provider's item id within its source segment. */
export function importedMessageIdentity(
  threadId: string,
  itemId: string
): AgentJournalItemIdentity {
  return {
    provider: 'legacy',
    agent: 'codex',
    sessionId: threadId,
    recordId: `${threadId}:${itemId}`
  }
}

/** The source group names every saved identity its projection can consult. */
export async function readCodexHistoryItems(
  input: CodexHistorySource & {
    signal?: AbortSignal
    reads: Pick<JournalSqlReads, 'historyItems' | 'codexReplies'>
    helper?: CodexHistoryHelper
    check: () => void
  },
  turn: Record<string, unknown>,
  journal: JournalHistoryItems
) {
  const turnId = String(turn.id)
  const keys = new Set([
    agentJournalItemKey(historyTurnIdentity(input, turnId)),
    agentJournalItemKey({
      provider: 'legacy',
      agent: 'codex',
      sessionId: input.sessionId,
      recordId: continuedOutsideRecordId(turnId)
    }),
    agentJournalItemKey({
      provider: 'orca',
      clientMessageId: `codex-compaction:${codexCompactionKey(input.threadId, turnId)}`
    })
  ])
  const last = input.helper?.replySlots?.get(turnId)
  const messages = new Map<number, CodexThreadItem>()
  const tools = new Set<string>()
  let ordinal = 0
  for (const raw of Array.isArray(turn.items) ? turn.items : []) {
    input.check()
    const item = readCodexThreadItem(raw)
    const { type } = item ?? readCodexJournalRecord(raw)
    const message = typeof type === 'string' && isCodexMessageItemType(type)
    const slot = ordinal
    if (message) {
      ordinal++
    }
    if (!item) {
      continue
    }
    if (input.unfinishedImport === turnId) {
      if (item.type === 'agentMessage') {
        keys.add(agentJournalItemKey(importedMessageIdentity(input.threadId, item.id)))
      }
      continue
    }
    keys.add(
      agentJournalItemKey(
        message
          ? { provider: 'codex', threadId: input.threadId, turnId, ordinal: slot }
          : codexNonMessageIdentity(
              input.threadId,
              turnId,
              item.id,
              input.helper ? undefined : true
            )
      )
    )
    if (!input.helper) {
      keys.add(agentJournalItemKey(codexNonMessageIdentity(input.threadId, turnId, item.id)))
    } else if (last !== undefined && message) {
      messages.set(slot, item)
    }
    if (last !== undefined && HISTORY_TOOL_CALL_TYPES.includes(item.type)) {
      tools.add(item.id)
    }
    for (const parent of [item.parentCallId, item.parentToolCallId]) {
      if (typeof parent === 'string') {
        keys.add(agentJournalItemKey(codexNonMessageIdentity(input.threadId, turnId, parent, true)))
        keys.add(agentJournalItemKey(codexNonMessageIdentity(input.threadId, turnId, parent)))
      }
    }
    if (typeof item.clientId === 'string') {
      keys.add(agentJournalItemKey({ provider: 'orca', clientMessageId: item.clientId }))
    }
  }
  const identity = (ordinal: number) => ({
    provider: 'codex' as const,
    threadId: input.threadId,
    turnId,
    ordinal
  })
  const key = (slot: number) => agentJournalItemKey(identity(slot))
  const shortened = last !== undefined && (ordinal <= last || input.helper?.snapshots?.has(turnId))
  if (shortened) {
    for (const [index, message] of messages) {
      if (message.type === 'agentMessage') {
        keys.delete(key(index))
      }
    }
  }
  if (!input.helper && ordinal === 0) {
    keys.add(agentJournalItemKey(codexRefusedPromptIdentity(input.threadId, turnId)))
  }
  journal.adopt(await input.reads.historyItems([...keys], { signal: input.signal }))
  input.check()
  const first = messages.get(0)?.type === 'userMessage' ? journal.item(key(0))?.body : null
  const inserted = first?.kind === 'message' && first.role === 'assistant'
  if (last === undefined || (!shortened && !inserted)) {
    return
  }
  const slots = new Map<number, AgentJournalItemIdentity | null>()
  for (const [index, message] of messages) {
    input.check()
    if (message.type !== 'agentMessage') {
      continue
    }
    const parent = message.parentCallId ?? message.parentToolCallId
    slots.set(index, null)
    if (
      typeof parent === 'string' &&
      !tools.has(parent) &&
      !([true, undefined] as const).some((history) => {
        const key = agentJournalItemKey(
          codexNonMessageIdentity(input.threadId, turnId, parent, history)
        )
        const body = journal.item(journal.canonicalItemId(key))?.body
        return body?.kind === 'tool-call' || body?.kind === 'diff'
      })
    ) {
      messages.delete(index)
    }
  }
  const { replies, next } = await matchCodexHelperReplies(
    { ...input, turnId, active: turn.status === 'inProgress' },
    messages,
    ordinal,
    last
  )
  const limit = input.helper?.partial ? last : Infinity
  const added: string[] = []
  for (const { index, slot, preserve, structured } of replies) {
    if (slot <= limit && (!preserve || structured)) {
      slots.set(index, identity(slot))
      added.push(key(slot))
    }
  }
  if (added.length) {
    journal.adopt(await input.reads.historyItems(added, { signal: input.signal }))
    input.check()
  }
  const shifted = replies.some(({ index, slot }) => slot !== index)
  if (shifted || turn.status === 'inProgress') {
    const positions = new Map(replies.map(({ index, slot }) => [messages.get(index)!.id, slot]))
    input.helper?.onReplyOrder?.({ turnId, next, positions, reads: input.reads })
  }
  return slots
}
