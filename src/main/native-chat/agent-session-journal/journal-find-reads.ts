import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'
import type { JournalSqlReads } from './journal-sql-reads-types'

export const JOURNAL_FIND_ROWS_PAGE = 1024
export const JOURNAL_FIND_TEXTS_PAGE = 128

/** A settled prose message in transcript order; its text never changes at this revision. */
export type JournalFindRow = {
  itemId: string
  sequence: number
  sequenceIndex: number
  ordinal: number
  revision: number
}
export type JournalFindRowsRead = { kind: 'find-rows'; after?: JournalFindRow | null }
export type JournalFindRowsResult = {
  kind: 'find-rows'
  revision: AgentJournalCursor
  rows: JournalFindRow[]
  done: boolean
}
export type JournalFindTextsRead = {
  kind: 'find-texts'
  itemIds: readonly string[]
  foldedQuery: string
  foldSearchVariants: boolean
}
/** Another bot's question or handoff in Orca's exact format (botRequestMail): the row's text without
 *  Orca's notes, which the chat shows instead once the host confirms the request reached it. */
export type JournalFindBotRequest = { messageId: string; mailbox: string } & (
  | { text: string }
  | { count: number }
)
export type JournalFindTextsResult = {
  kind: 'find-texts'
  epoch: string
  /** How many requested IDs this page covered, including IDs that no longer exist. */
  consumed: number
  /** Large projections return their count. Null means the row could not be searched. */
  texts: ({
    itemId: string
    revision: number
    request?: JournalFindBotRequest
    /** Searched as it stands now, but not kept: a later read may count it otherwise. */
    unsettled?: true
  } & ({ text: string } | { count: number | null }))[]
}

export type JournalSqlFindReads = {
  findRows(after?: JournalFindRow | null, signal?: AbortSignal): Promise<JournalFindRowsResult>
  findTexts(
    itemIds: readonly string[],
    foldedQuery: string,
    foldSearchVariants: boolean,
    signal?: AbortSignal
  ): Promise<JournalFindTextsResult>
}

/** The journal's reads plus Find's two procedures, each run on a reader worker, never on main. */
export function withJournalSqlFindReads(
  readers: Pick<JournalSqlReaderPool, 'point'>,
  sessionId: string,
  reads: Omit<JournalSqlReads, keyof JournalSqlFindReads>
): JournalSqlReads {
  return {
    ...reads,
    findRows: async (after, signal) => {
      const result = await readers.point(
        { sessionId, operation: { kind: 'find-rows', after } },
        { signal }
      )
      if (result.kind !== 'find-rows') {
        throw new Error(`journal reader answered ${result.kind} for find-rows`)
      }
      return result
    },
    findTexts: async (itemIds, foldedQuery, foldSearchVariants, signal) => {
      const result = await readers.point(
        { sessionId, operation: { kind: 'find-texts', itemIds, foldedQuery, foldSearchVariants } },
        { signal }
      )
      if (result.kind !== 'find-texts') {
        throw new Error(`journal reader answered ${result.kind} for find-texts`)
      }
      return result
    }
  }
}
