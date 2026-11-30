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
import { NativeChatFindIndex } from './native-chat-find-index'

const CACHE_BYTES = 64 * 1024 * 1024
type Kept = { path: string; version: string; query: string; index: NativeChatFindIndex }
const kept = new Map<string, Kept>()
let expires: ReturnType<typeof setTimeout> | undefined

function remember(source: string, result: Kept): void {
  kept.delete(source)
  kept.set(source, result)
  let bytes = [...kept.values()].reduce((total, cached) => total + cached.index.retainedBytes, 0)
  for (const [key, cached] of kept) {
    if (kept.size <= 2 && bytes <= CACHE_BYTES) {
      break
    }
    bytes -= cached.index.retainedBytes
    kept.delete(key)
  }
  clearTimeout(expires)
  expires = setTimeout(() => kept.clear(), 60_000)
  unrefTimer(expires)
}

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
  const warm = kept.get(source)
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
      kept.delete(source)
      return findInOpenCodeTranscript({ agent, sessionId, input }, signal)
    }
    throw error
  }
  if (
    warm?.version === version &&
    warm.query === input.query &&
    (input.start === undefined || warm.index.has(input.start.entryId))
  ) {
    remember(source, warm)
    return warm.index.select(input)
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
      if (warm) {
        kept.delete(source)
        return findInOpenCodeTranscript({ agent, sessionId, input }, signal)
      }
      return { error: 'Transcript unavailable' }
    }
    if (page.documents.length > 0) {
      for (const document of page.documents) {
        budget.retain(document.entryId)
      }
      pages.push(page.documents)
    }
    if (!page.hasMore) {
      if ((await databaseVersion(dbPath, signal)) !== version) {
        return { error: 'Transcript changed while searching' }
      }
      const documents = pages.toReversed().flat()
      const index = new NativeChatFindIndex(
        documents.map((row, sequence) => ({ ...row, sequence, sequenceIndex: 0 })),
        CACHE_BYTES
      )
      remember(source, { path: dbPath, version, query: input.query, index })
      return selectNativeChatFindMatch(documents, input)
    }
    beforeMessageRowId = page.beforeMessageRowId ?? undefined
    if (beforeMessageRowId === undefined || visited.has(beforeMessageRowId)) {
      return { error: 'Transcript changed while searching' }
    }
    visited.add(beforeMessageRowId)
  }
}
