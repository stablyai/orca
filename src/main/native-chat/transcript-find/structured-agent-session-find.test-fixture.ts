import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  messageFixture,
  target
} from '../agent-session-journal/writing/journal-sql-message.test-fixture'
import {
  readJournalSqlFindTexts,
  readJournalSqlPoint
} from '../agent-session-journal/journal-sql-point-read'
import type { JournalSqlFindReads } from '../agent-session-journal/find/journal-find-reads'
import { measureJournalReaderReply } from '../agent-session-journal/sql-reader/journal-sql-reader-reply-limit'

/** A real journal whose Find reads run the reader procedures in process. */
export function findJournal() {
  const fixture = messageFixture()
  const textReads: string[] = []
  const countReads: string[] = []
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
  const point = async (operation: Parameters<typeof readJournalSqlPoint>[1]['operation']) => {
    const { reply } = measureJournalReaderReply({
      type: 'point' as const,
      id: 1,
      result:
        operation.kind === 'find-texts'
          ? await readJournalSqlFindTexts(fixture.db, target.sessionId, operation)
          : readJournalSqlPoint(fixture.db, { sessionId: target.sessionId, operation })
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
      const result = await point(
        after === undefined ? { kind: 'find-rows' } : { kind: 'find-rows', after }
      )
      if (result.kind !== 'find-rows') {
        throw new Error(result.kind)
      }
      return result
    },
    findContext: async (sequence) => {
      const result = await point({ kind: 'find-context', sequence })
      if (result.kind !== 'find-context') {
        throw new Error(result.kind)
      }
      return result
    },
    findTexts: async (itemIds, foldedQuery, foldSearchVariants) => {
      const result = await point({ kind: 'find-texts', itemIds, foldedQuery, foldSearchVariants })
      if (result.kind !== 'find-texts') {
        throw new Error(result.kind)
      }
      textReads.push(...itemIds.slice(0, result.consumed))
      for (const entry of result.texts) {
        if ('count' in entry) {
          countReads.push(entry.itemId)
        }
      }
      return result
    }
  }
  return { db: fixture.db, say, reads, textReads, countReads, headerPages: () => headerPages }
}
