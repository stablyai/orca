import { homedir } from 'node:os'
import { join } from 'node:path'
import { readdir } from 'node:fs/promises'
import {
  directoryTranscriptImport,
  type StructuredAgentTranscriptImport
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'

export const GEMINI_SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

export const GEMINI_TRANSCRIPT_IMPORT: StructuredAgentTranscriptImport = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) =>
    accountHomePath.endsWith('.gemini')
      ? join(accountHomePath, 'tmp')
      : join(accountHomePath, '.gemini', 'tmp'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [
    ...new Set([
      selectedAccountHomePath,
      join(homedir(), '.gemini'),
      homedir()
    ])
  ],
  findTranscript: ({ providerSessionId, store }) =>
    findGeminiSessionTranscript(store, providerSessionId)
})

export async function findGeminiSessionTranscript(
  store: string,
  sessionId: string
): Promise<string | null> {
  if (!GEMINI_SESSION_ID_PATTERN.test(sessionId)) {
    return null
  }
  const prefix = sessionId.split('-')[0] ?? sessionId
  try {
    const projects = await readdir(store)
    for (const proj of projects) {
      const chatsDir = join(store, proj, 'chats')
      try {
        const files = await readdir(chatsDir)
        for (const file of files) {
          if (
            file.endsWith('.jsonl') &&
            (file.includes(sessionId) || (prefix && file.includes(prefix)))
          ) {
            const candidate = join(chatsDir, file)
            if (await isTranscriptFile(candidate)) {
              return (await GEMINI_TRANSCRIPT_IMPORT.admitTranscriptPath({
                store,
                transcriptPath: candidate
              }))
                ? candidate
                : null
            }
          }
        }
      } catch {
        // Skip inaccessible chats subdirectories
      }
    }
  } catch {
    // Store itself missing
  }
  return null
}
