import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { NativeChatFindDocument } from '../../../shared/native-chat/find/native-chat-session-find'

export const JOURNAL_FIND_PAGE_SIZE = 128

export type JournalFindDocument = NativeChatFindDocument & {
  sequence: number
  sequenceIndex: number
}

export type JournalFindPosition = {
  sequence: number
  sequenceIndex: number
  ordinal: number
}

export type JournalFindPageRequest = {
  kind: 'find-page'
  query: string
  afterOrdinal: number
  /** Keyset cursor for cold scans over `journal_items_visible_position` starting at context floor. */
  afterPosition?: JournalFindPosition
  revision: AgentJournalCursor
  changes?: { after: number; floor: number }
  /** Paginate body search over a deduplicated set of changed item IDs without rescanning history. */
  changedIds?: readonly string[]
}

export type JournalFindPage = {
  kind: 'find-page'
  nextOrdinal: number | null
  nextPosition?: JournalFindPosition | null
  documents: JournalFindDocument[]
  changed?: true
  floor: number
  /** Latest observed journal sequence in this epoch; monotonic tail appends do not abort scans. */
  sequence?: number
  changedIds?: string[]
  nextChange?: number
  rescan?: true
}

export type JournalSqlFindReads = {
  findCursor(signal?: AbortSignal): Promise<AgentJournalCursor>
  findPage(
    input: Omit<JournalFindPageRequest, 'kind'>,
    signal?: AbortSignal
  ): Promise<JournalFindPage>
}
