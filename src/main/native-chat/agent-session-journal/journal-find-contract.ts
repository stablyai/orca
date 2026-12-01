import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { NativeChatFindDocument } from '../../../shared/native-chat/find/native-chat-session-find'

export const JOURNAL_FIND_PAGE_SIZE = 128

export type JournalFindDocument = NativeChatFindDocument & {
  sequence: number
  sequenceIndex: number
}
export type JournalFindPosition = { sequence: number; sequenceIndex: number; ordinal: number }
export type JournalFindCursorRequest = { kind: 'find-cursor'; entryId?: string }
export type JournalFindCursorResult = {
  kind: 'find-cursor'
  cursor: AgentJournalCursor
  entrySequence?: number
}

export type JournalFindPageRequest = {
  kind: 'find-page'
  query: string
  afterOrdinal: number
  afterPosition?: JournalFindPosition
  revision: AgentJournalCursor
  changes?: { after: number; floor: number }
  changedIds?: readonly string[]
}

export type JournalFindPage = {
  kind: 'find-page'
  nextOrdinal: number | null
  nextPosition?: JournalFindPosition | null
  documents: JournalFindDocument[]
  changed?: true
  floor: number
  sequence?: number
  changedIds?: string[]
  nextChange?: number
  rescan?: true
}

export type JournalSqlFindReads = {
  findCursor(
    signal?: AbortSignal,
    entryId?: string
  ): Promise<{ cursor: AgentJournalCursor; entrySequence?: number }>
  findPage(
    input: Omit<JournalFindPageRequest, 'kind'>,
    signal?: AbortSignal
  ): Promise<JournalFindPage>
}
