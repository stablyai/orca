import {
  selectNativeChatFindMatch,
  type NativeChatFindArgs,
  type NativeChatFindDocument,
  type NativeChatFindOutcome
} from '../../../shared/native-chat/find/native-chat-session-find'
import { readOpenCodeFindPageViaWorker } from '../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import { discoverOpenCodeTranscriptDatabase } from '../transcript-history/opencode/transcript-opencode-database'
import { NativeChatFindDocumentBudget } from './native-chat-find-document-budget'
import { readTranscriptFileVersion } from '../transcript-watching/transcript-file-version'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { unrefTimer } from '../../../shared/timers/unref-timer'

let kept:
  | {
      source: string
      path: string
      version: string
      query: string
      documents: NativeChatFindDocument[]
    }
  | undefined
let expires: ReturnType<typeof setTimeout> | undefined

async function databaseVersion(dbPath: string, signal?: AbortSignal): Promise<string> {
  const files = await Promise.all(
    [dbPath, `${dbPath}-wal`].map(async (path) => {
      try {
        return await readTranscriptFileVersion(path, signal)
      } catch (error) {
        signal?.throwIfAborted()
        if (path !== dbPath && isENOENT(error)) {
          return null
        }
        throw error
      }
    })
  )
  return JSON.stringify(files)
}

export async function findInOpenCodeTranscript(
  { sessionId, agent, input }: NativeChatFindArgs,
  signal?: AbortSignal
): Promise<NativeChatFindOutcome> {
  const visibility = agent === 'zcode' ? { agent: 'zcode' as const } : {}
  const source = `${agent}\0${sessionId}`
  const warm = kept?.source === source ? kept : undefined
  const dbPath =
    warm?.path ?? (await discoverOpenCodeTranscriptDatabase(sessionId, signal, visibility.agent))
  if (!dbPath) {
    return { error: 'Transcript unavailable' }
  }
  let version: string
  try {
    version = await databaseVersion(dbPath, signal)
  } catch (error) {
    if (warm && isENOENT(error)) {
      kept = undefined
      return findInOpenCodeTranscript({ agent, sessionId, input }, signal)
    }
    throw error
  }
  if (
    warm?.version === version &&
    warm.query === input.query &&
    (input.start === undefined ||
      warm.documents.some((document) => document.entryId === input.start?.entryId)) &&
    input.messageAnchor === undefined
  ) {
    return selectNativeChatFindMatch(warm.documents, input)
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
      const documents = pages.toReversed().flat()
      if ((await databaseVersion(dbPath, signal)) === version) {
        kept = { source, path: dbPath, version, query: input.query, documents }
        clearTimeout(expires)
        expires = setTimeout(() => {
          kept = undefined
        }, 60_000)
        unrefTimer(expires)
      }
      return selectNativeChatFindMatch(documents, input)
    }
    beforeMessageRowId = page.beforeMessageRowId ?? undefined
    if (beforeMessageRowId === undefined || visited.has(beforeMessageRowId)) {
      return { error: 'Transcript changed while searching' }
    }
    visited.add(beforeMessageRowId)
  }
}
