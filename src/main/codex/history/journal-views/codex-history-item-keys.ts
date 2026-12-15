import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalTurnItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { continuedOutsideRecordId } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { codexTurnLifecycleIdentity } from '../../structured/journal/codex-structured-journal-translation-turns'
import { codexCompactionKey } from '../../structured/journal/codex-structured-journal-compactions'
import {
  codexNonMessageIdentity,
  isCodexMessageItemType
} from '../../structured/items/codex-thread-item-identity'
import { readCodexJournalRecord } from '../../structured/journal/codex-structured-journal-translation-values'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'

type CodexHistorySource = {
  sessionId: string
  threadId: string
  unfinishedImports?: ReadonlySet<string>
}

export function historyTurnIdentity(input: CodexHistorySource, turnId: string) {
  return codexTurnLifecycleIdentity(
    input.unfinishedImports?.has(turnId) ? input.threadId : input.sessionId,
    turnId
  )
}

export function isUnfinishedImportedTurn(
  threadId: string,
  key: string,
  body: AgentJournalTurnItem
): boolean {
  if (
    body.startedAt === undefined ||
    body.completedAt !== undefined ||
    body.outcome ||
    !body.userItemId ||
    key !== agentJournalItemKey(codexTurnLifecycleIdentity(threadId, body.turnId))
  ) {
    return false
  }
  // A fork can inherit a parent's turn; its opener names the parent rollout.
  const opener = parseAgentJournalItemKey(body.userItemId)
  return (
    opener?.provider === 'legacy' &&
    opener.agent === 'codex' &&
    opener.sessionId === threadId &&
    opener.recordId.startsWith(`${threadId}:`)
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
export function codexHistoryItemKeys(
  input: CodexHistorySource & {
    check: () => void
  },
  turn: Record<string, unknown>
): string[] {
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
  let ordinal = 0
  for (const raw of Array.isArray(turn.items) ? turn.items : []) {
    input.check()
    const item = readCodexJournalRecord(raw)
    const message = typeof item.type === 'string' && isCodexMessageItemType(item.type)
    const slot = ordinal
    if (message) {
      ordinal++
    }
    if (typeof item.id !== 'string' || typeof item.type !== 'string') {
      continue
    }
    if (input.unfinishedImports?.has(turnId)) {
      if (item.type === 'agentMessage') {
        keys.add(agentJournalItemKey(importedMessageIdentity(input.threadId, item.id)))
      }
      continue
    }
    keys.add(
      agentJournalItemKey(
        message
          ? { provider: 'codex', threadId: input.threadId, turnId, ordinal: slot }
          : codexNonMessageIdentity(input.threadId, turnId, item.id, true)
      )
    )
    keys.add(agentJournalItemKey(codexNonMessageIdentity(input.threadId, turnId, item.id)))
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
  return [...keys]
}
