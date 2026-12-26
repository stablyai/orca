import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalHistoryItems } from '../../../native-chat/agent-session-journal/history/journal-history-items'
import {
  codexNonMessageIdentity,
  isCodexMessageItemType,
  type CodexThreadItem
} from '../../structured/items/codex-thread-item-identity'
import type { CodexHistoryObservedTurn, HistoryAnchor } from './codex-history-source-facts'

export function codexHistoryAddresses(input: {
  threadId: string
  journal: JournalHistoryItems
  /** A helper's rows sit in its parent's turn, so only their keys name their own. */
  helper?: boolean
}) {
  const row = (key: string) => input.journal.item(input.journal.canonicalItemId(key))
  const sameTurn = (
    saved: AgentJournalRenderItem,
    key: string,
    turn: CodexHistoryObservedTurn
  ): boolean => {
    if (input.helper && saved.agentId !== input.threadId) {
      return false
    }
    if (!input.helper && saved.turnScope?.kind === 'turn') {
      return input.journal.canonicalItemId(saved.turnScope.turnItemId) === turn.key
    }
    const identity = parseAgentJournalItemKey(key)
    if (identity?.provider === 'codex') {
      return identity.threadId === input.threadId && identity.turnId === turn.id
    }
    if (
      identity?.provider === 'orca' &&
      identity.clientMessageId.startsWith('codex-history-item:')
    ) {
      const encoded = identity.clientMessageId.slice('codex-history-item:'.length)
      const parts: unknown = JSON.parse(encoded)
      return Array.isArray(parts) && parts[1] === input.threadId && parts[2] === turn.id
    }
    // A live key names no turn; a helper's item ids are its own across turns.
    return input.helper === true && identity?.provider === 'orca'
  }
  const address = (
    identity: AgentJournalItemIdentity,
    item: CodexThreadItem,
    turn: CodexHistoryObservedTurn
  ) => {
    const key = agentJournalItemKey(identity)
    const resolved = (
      identity: AgentJournalItemIdentity,
      key: string,
      saved: AgentJournalRenderItem | null
    ) => {
      const canonical = input.journal.canonicalItemId(key)
      return {
        identity: parseAgentJournalItemKey(canonical) ?? identity,
        saved,
        key: canonical,
        aliases: saved && canonical !== key ? [{ key, saved }] : []
      }
    }
    const history = row(key)
    if (history) {
      return sameTurn(history, key, turn) ? resolved(identity, key, history) : null
    }
    if (!isCodexMessageItemType(item.type)) {
      const live = codexNonMessageIdentity(input.threadId, turn.id, item.id)
      const liveKey = agentJournalItemKey(live),
        saved = row(liveKey)
      if (saved && sameTurn(saved, liveKey, turn)) {
        return resolved(live, liveKey, saved)
      }
    }
    return resolved(identity, key, null)
  }
  const savedParent = (id: string, turn: CodexHistoryObservedTurn): HistoryAnchor | null => {
    for (const identity of [
      codexNonMessageIdentity(input.threadId, turn.id, id, true),
      codexNonMessageIdentity(input.threadId, turn.id, id)
    ]) {
      const key = agentJournalItemKey(identity),
        saved = row(key)
      if (saved && sameTurn(saved, key, turn) && !input.journal.presentationRemoved(key)) {
        return { key, saved }
      }
    }
    return null
  }
  return { address, savedParent }
}
