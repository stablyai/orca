import { unrefTimer } from '../../../../../shared/timers/unref-timer'
import type { JournalSqlReads } from '../../../agent-session-journal/journal-sql-reads'
import {
  selectNativeChatFindMatch,
  type NativeChatFindInput,
  type NativeChatFindOutcome
} from '../../../../../shared/native-chat/find/native-chat-session-find'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalFindPage } from '../../../agent-session-journal/journal-domain-find'

const completed = new Map<string, JournalFindPage['documents']>()
let expiration: ReturnType<typeof setTimeout> | undefined

function retainScan(key: string, rows: JournalFindPage['documents']): void {
  if (rows.length > 8192 || rows.reduce((size, row) => size + row.entryId.length, 0) > 262_144) {
    return
  }
  completed.set(key, rows)
  if (completed.size > 4) {
    completed.delete(completed.keys().next().value!)
  }
  clearTimeout(expiration)
  expiration = setTimeout(() => completed.clear(), 60_000)
  unrefTimer(expiration)
}

export async function findInStructuredAgentSession(
  reads: Pick<JournalSqlReads, 'cursor' | 'findPage' | 'canonicalItemId'>,
  sessionId: string,
  input: NativeChatFindInput,
  signal?: AbortSignal
): Promise<NativeChatFindOutcome> {
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted()
    const revision = await reads.cursor()
    const key = JSON.stringify([sessionId, revision.epoch, revision.sequence, input.query])
    let documents = completed.get(key)
    if (!documents) {
      documents = []
      let afterOrdinal = -1
      for (;;) {
        signal?.throwIfAborted()
        const page = await reads.findPage({ query: input.query, afterOrdinal, revision })
        if (page.changed) {
          documents = undefined
          break
        }
        documents.push(...page.documents)
        if (page.nextOrdinal === null) {
          break
        }
        afterOrdinal = page.nextOrdinal
      }
      if (!documents) {
        continue
      }
      documents.sort((a, b) => a.sequence - b.sequence || a.sequenceIndex - b.sequenceIndex)
      retainScan(key, documents)
    }
    const { messageAnchor, sourceSessionId } = input
    if (typeof messageAnchor !== 'string' || !sourceSessionId) {
      return selectNativeChatFindMatch(documents, input)
    }
    const claudeKey = agentJournalItemKey({
      provider: 'claude',
      sessionId: sourceSessionId,
      uuid: messageAnchor
    })
    const canonical = await reads.canonicalItemId(claudeKey)
    const match = documents.find(({ entryId }) => {
      if (entryId === canonical) {
        return true
      }
      const identity = parseAgentJournalItemKey(entryId)
      return (
        (identity?.provider === 'claude' && identity.uuid === messageAnchor) ||
        (identity?.provider === 'legacy' &&
          (identity.recordId === messageAnchor ||
            identity.recordId === `${sourceSessionId}:${messageAnchor}`))
      )
    })
    if (!match) {
      return { totalMatches: 0, activeIndex: -1, navigation: [], match: null }
    }
    return selectNativeChatFindMatch(documents, { ...input, messageAnchor: match.entryId })
  }
  return { error: 'superseded' }
}
