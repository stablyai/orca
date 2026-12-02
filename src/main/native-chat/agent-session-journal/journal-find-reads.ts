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
export type JournalFindTextsRead = { kind: 'find-texts'; itemIds: readonly string[] }
export type JournalFindTextsResult = {
  kind: 'find-texts'
  epoch: string
  /** How many requested IDs this page covered, including IDs that no longer exist. */
  consumed: number
  /** Null means the text must be counted on the reader instead of sent to main. */
  texts: { itemId: string; revision: number; text: string | null }[]
}
export type JournalFindTextCountRead = {
  kind: 'find-text-count'
  row: JournalFindRow
  epoch: string
  foldedQuery: string
}
export type JournalFindTextCountResult = { kind: 'find-text-count'; count: number | null }

export type JournalSqlFindReads = {
  findRows(after?: JournalFindRow | null, signal?: AbortSignal): Promise<JournalFindRowsResult>
  findTexts(itemIds: readonly string[], signal?: AbortSignal): Promise<JournalFindTextsResult>
  findTextCount(
    input: Omit<JournalFindTextCountRead, 'kind'>,
    signal?: AbortSignal
  ): Promise<number | null>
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
    findTexts: async (itemIds, signal) => {
      const result = await readers.point(
        { sessionId, operation: { kind: 'find-texts', itemIds } },
        { signal }
      )
      if (result.kind !== 'find-texts') {
        throw new Error(`journal reader answered ${result.kind} for find-texts`)
      }
      return result
    },
    findTextCount: async (input, signal) => {
      const result = await readers.point(
        { sessionId, operation: { kind: 'find-text-count', ...input } },
        { signal }
      )
      if (result.kind !== 'find-text-count') {
        throw new Error(`journal reader answered ${result.kind} for find-text-count`)
      }
      return result.count
    }
  }
}
