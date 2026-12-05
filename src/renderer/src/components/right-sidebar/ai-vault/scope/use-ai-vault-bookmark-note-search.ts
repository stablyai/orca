import { useMemo } from 'react'
import { aiVaultBookmarkKey } from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import type {
  AiVaultAgent,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultBookmarkNoteMatchesQuery } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { useAiVaultSessionBookmarks } from './ai-vault-session-bookmarks'

const NO_SESSIONS: readonly AiVaultSession[] = []

/**
 * Notes by bookmark key for the panel's own filter, and, while a full-text search runs, the listed
 * sessions whose note matches the query: the host's transcript index doesn't know notes.
 */
export function useAiVaultBookmarkNoteSearch(args: {
  query: string
  searching: boolean
  agents: readonly AiVaultAgent[]
  history: readonly AiVaultSession[]
}): { notes: ReadonlyMap<string, string>; noteMatches: readonly AiVaultSession[] } {
  const { query, searching, agents, history } = args
  const { bookmarks } = useAiVaultSessionBookmarks()
  const notes = useMemo(
    () =>
      new Map(
        bookmarks.flatMap((bookmark) =>
          bookmark.note ? [[aiVaultBookmarkKey(bookmark), bookmark.note] as const] : []
        )
      ),
    [bookmarks]
  )
  const noteMatches = useMemo(() => {
    if (!searching || notes.size === 0) {
      return NO_SESSIONS
    }
    return history.filter((session) => {
      const note = notes.get(aiVaultBookmarkKey(session))
      return (
        note !== undefined &&
        agents.includes(session.agent) &&
        aiVaultBookmarkNoteMatchesQuery(session, note, query)
      )
    })
  }, [agents, history, notes, query, searching])
  return { notes, noteMatches }
}
