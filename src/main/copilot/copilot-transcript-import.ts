import { join } from 'node:path'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { admitTranscriptPath } from '../native-chat/transcript-discovery/transcript-path-admission'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'

export const COPILOT_SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** Resolve `<store>/<sessionId>/events.jsonl` only when it is a regular file contained inside `store`. */
export async function findCopilotSessionTranscript(
  store: string,
  sessionId: string
): Promise<string | null> {
  if (!COPILOT_SESSION_ID_PATTERN.test(sessionId)) {
    return null
  }
  const candidate = join(store, sessionId, 'events.jsonl')
  if (!(await isTranscriptFile(candidate))) {
    return null
  }
  return (await admitTranscriptPath(store, candidate)) ? candidate : null
}

/** Copilot saves `<session-id>/events.jsonl` under `<COPILOT_HOME>/session-state`; chats and terminals share it. */
export const COPILOT_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'session-state'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [selectedAccountHomePath],
  findTranscript: ({ providerSessionId, store }) =>
    findCopilotSessionTranscript(store, providerSessionId)
})
