import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { messageFixture, target } from '../agent-session-journal/journal-sql-message.test-fixture'
import { readJournalSqlPoint } from '../agent-session-journal/journal-sql-point-read'
import type { JournalSqlFindReads } from '../agent-session-journal/journal-find-reads'
import { measureJournalReaderReply } from '../agent-session-journal/journal-sql-reader-reply-limit'

/** A real journal whose Find reads run the reader procedures in process. */
export function findJournal() {
  const fixture = messageFixture()
  const textReads: string[] = []
  let headerPages = 0
  const say = (
    sequence: number,
    role: AgentJournalMessageItem['role'],
    text: string,
    state?: AgentJournalMessageItem['state']
  ) => {
    fixture.seedItem({
      itemId: `m${sequence}`,
      revision: 1,
      sequence,
      observedAt: sequence,
      body: {
        kind: 'message',
        role,
        blocks: [{ type: 'text', text }],
        ...(state ? { state } : {})
      },
      turnScope: { kind: 'thread' }
    })
    fixture.db
      .prepare('UPDATE journal_chat_state SET last_sequence=? WHERE session_id=?')
      .run(sequence, target.sessionId)
  }
  const point = (operation: Parameters<typeof readJournalSqlPoint>[1]['operation']) => {
    const { reply } = measureJournalReaderReply({
      type: 'point' as const,
      id: 1,
      result: readJournalSqlPoint(fixture.db, { sessionId: target.sessionId, operation })
    })
    if (reply.type === 'failed') {
      throw new Error(reply.error.message)
    }
    return reply.result
  }
  const reads: JournalSqlFindReads = {
    findRows: async (after) => {
      if (after !== undefined) {
        headerPages++
      }
      const result = point(
        after === undefined ? { kind: 'find-rows' } : { kind: 'find-rows', after }
      )
      if (result.kind !== 'find-rows') {
        throw new Error(result.kind)
      }
      return result
    },
    findTexts: async (itemIds) => {
      const result = point({ kind: 'find-texts', itemIds })
      if (result.kind !== 'find-texts') {
        throw new Error(result.kind)
      }
      textReads.push(...itemIds.slice(0, result.consumed))
      return result
    },
    findTextCount: async (input) => {
      const result = point({ kind: 'find-text-count', ...input })
      if (result.kind !== 'find-text-count') {
        throw new Error(result.kind)
      }
      return result.count
    }
  }
  return { db: fixture.db, say, reads, textReads, headerPages: () => headerPages }
}
