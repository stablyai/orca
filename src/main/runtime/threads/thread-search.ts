import { stat } from 'node:fs/promises'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { foldSearchText } from '../../../shared/locale-lowercase-index'
import { nativeChatFindSource } from '../../../shared/native-chat/find/native-chat-find-text'
import type {
  ThreadSearchChat,
  ThreadSearchResult
} from '../../../shared/rpc-contract/threads/thread-search-params'
import type { JournalSqlFindReads } from '../../native-chat/agent-session-journal/journal-find-reads'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { findInStructuredAgentSession } from '../../native-chat/transcript-find/structured-agent-session-find'
import { readNativeChatTranscript } from '../../native-chat/transcript-reader'

type TerminalChat = Extract<ThreadSearchChat, { agent: string }>

// The journal has four readers; one stays free for the chat on screen.
const CHATS_AT_ONCE = 3

// Typing searches the same transcripts again and again.
const transcripts = new BoundedMap<string, string>({
  maxEntries: 500,
  maxBytes: 32 * 2 ** 20,
  sizeOf: (text, key) => 2 * (text.length + key.length)
})

async function terminalText({ agent, providerSessionId, cwd }: TerminalChat): Promise<string> {
  const filePath = await resolveSessionFilePath(agent, providerSessionId, {
    cwd,
    includeCompressedCodex: true
  }).catch(() => null)
  const file = filePath && (await stat(filePath).catch(() => null))
  const version = file && `${agent}:${filePath}:${file.mtimeMs}:${file.size}`
  const known = version && transcripts.get(version)
  if (known) {
    return known
  }
  const read = await readNativeChatTranscript(agent, providerSessionId, {
    cwd,
    ...(filePath ? { filePath } : {})
  })
  if ('error' in read) {
    throw new Error(read.error)
  }
  const text = foldSearchText(
    read.messages.flatMap((message) => nativeChatFindSource(message) ?? []).join('\n')
  )
  if (version) {
    transcripts.set(version, text)
  }
  return text
}

export async function searchThreads(
  chats: readonly ThreadSearchChat[],
  query: string,
  readsOf: (sessionId: string) => Promise<JournalSqlFindReads>,
  signal?: AbortSignal
): Promise<ThreadSearchResult> {
  const folded = foldSearchText(query)
  const result: ThreadSearchResult = { matches: [], unreadable: 0 }
  await mapWithConcurrency(chats, CHATS_AT_ONCE, async (chat) => {
    signal?.throwIfAborted()
    try {
      const found =
        'agent' in chat
          ? (await terminalText(chat)).includes(folded)
          : (
              await findInStructuredAgentSession(
                await readsOf(chat.sessionId),
                chat.sessionId,
                { query, firstOnly: true, foldSearchVariants: true },
                signal
              )
            ).match !== null
      if (found) {
        result.matches.push(chat.key)
      }
    } catch {
      signal?.throwIfAborted()
      result.unreadable++
    }
  })
  return result
}
