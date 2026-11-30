import {
  selectNativeChatFindMatch,
  type NativeChatFindArgs,
  type NativeChatFindDocument,
  type NativeChatFindOutcome
} from '../../../shared/native-chat/find/native-chat-session-find'
import { readOpenCodeFindPageViaWorker } from '../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import { discoverOpenCodeTranscriptDatabase } from '../transcript-history/opencode/transcript-opencode-database'
import { NativeChatFindDocumentBudget } from './native-chat-find-document-budget'

export async function findInOpenCodeTranscript(
  { sessionId, agent, input }: NativeChatFindArgs,
  signal?: AbortSignal
): Promise<NativeChatFindOutcome> {
  const visibility = agent === 'zcode' ? { agent: 'zcode' as const } : {}
  const dbPath = await discoverOpenCodeTranscriptDatabase(sessionId, signal, visibility.agent)
  if (!dbPath) {
    return { error: 'Transcript unavailable' }
  }
  const pages: NativeChatFindDocument[][] = []
  const budget = new NativeChatFindDocumentBudget()
  const visited = new Set<number>()
  let beforeMessageRowId: number | undefined
  for (;;) {
    signal?.throwIfAborted()
    const page = await readOpenCodeFindPageViaWorker(
      {
        dbPath,
        sessionId,
        limit: 256,
        find: input,
        ...(beforeMessageRowId === undefined ? {} : { beforeMessageRowId }),
        ...visibility
      },
      signal
    )
    if (!page) {
      return { error: 'Transcript unavailable' }
    }
    if (page.documents.length > 0) {
      for (const document of page.documents) {
        budget.retain(document.entryId)
      }
      pages.push(page.documents)
    }
    if (!page.hasMore) {
      return selectNativeChatFindMatch(pages.toReversed().flat(), input)
    }
    beforeMessageRowId = page.beforeMessageRowId ?? undefined
    if (beforeMessageRowId === undefined || visited.has(beforeMessageRowId)) {
      return { error: 'Transcript changed while searching' }
    }
    visited.add(beforeMessageRowId)
  }
}
