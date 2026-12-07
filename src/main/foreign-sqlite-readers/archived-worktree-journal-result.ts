import type { ArchivedWorktreeChatMessage } from '../../shared/archived-worktree-chats/archived-worktree-chat-types'

export type ArchivedWorktreeJournalReadArgs = {
  readonly dbPath: string
  readonly orcaSessionId: string
  readonly limit: number
}

export type ArchivedWorktreeJournalReadResult = {
  readonly found: boolean
  readonly messages: ArchivedWorktreeChatMessage[]
  readonly hasMore: boolean
}

export function parseArchivedWorktreeJournalReadResult(
  value: unknown
): ArchivedWorktreeJournalReadResult | null {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('found' in value) ||
    typeof value.found !== 'boolean' ||
    !('messages' in value) ||
    !Array.isArray(value.messages) ||
    !('hasMore' in value) ||
    typeof value.hasMore !== 'boolean'
  ) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker serializes validated ArchivedWorktreeChatMessage entries from readArchivedWorktreeJournal.
  return value as ArchivedWorktreeJournalReadResult
}

export function archivedWorktreeJournalReadFailure(): ArchivedWorktreeJournalReadResult {
  return { found: false, messages: [], hasMore: false }
}
