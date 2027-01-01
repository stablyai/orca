import type { FindFoldMode } from '#shared/locale-lowercase-index'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import type { JournalSqlReads } from '../journal-sql-reads-types'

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
/** Where a history page may end so it holds this row and the messages after it. */
export type JournalFindContextRead = { kind: 'find-context'; sequence: number }
export type JournalFindContextResult = {
  kind: 'find-context'
  /** Exclusive history cursor; null reads the tail. Absent when no later message fits the page. */
  contextBefore?: number | null
}
export type JournalFindTextsRead = {
  kind: 'find-texts'
  itemIds: readonly string[]
  foldedQuery: string
  foldSearchVariants: FindFoldMode
}
export type JournalFindTextsResult = {
  kind: 'find-texts'
  epoch: string
  /** How many requested IDs this page covered, including IDs that no longer exist. */
  consumed: number
  /** Large projections return their count. Null means the row could not be searched. */
  texts: ({ itemId: string; revision: number } & ({ text: string } | { count: number | null }))[]
}

export type JournalSqlFindReads = {
  findRows(after?: JournalFindRow | null, signal?: AbortSignal): Promise<JournalFindRowsResult>
  findContext(sequence: number, signal?: AbortSignal): Promise<JournalFindContextResult>
  findTexts(
    itemIds: readonly string[],
    foldedQuery: string,
    foldSearchVariants: FindFoldMode,
    signal?: AbortSignal
  ): Promise<JournalFindTextsResult>
}

/** The journal's reads plus Find's procedures, each run on a reader worker, never on main. */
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
    findContext: async (sequence, signal) => {
      const result = await readers.point(
        { sessionId, operation: { kind: 'find-context', sequence } },
        { signal }
      )
      if (result.kind !== 'find-context') {
        throw new Error(`journal reader answered ${result.kind} for find-context`)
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
