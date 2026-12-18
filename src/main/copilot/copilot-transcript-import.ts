import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'

export const COPILOT_SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** Copilot saves `<session-id>/events.jsonl` under `<COPILOT_HOME>/session-state`; chats and terminals share it. */
export const COPILOT_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'session-state'),
  // The chat's own home, then the one Session History lists Copilot's conversations from.
  accountHomeCandidates: ({ selectedAccountHomePath }) => [
    ...new Set([
      selectedAccountHomePath,
      resolveAbsoluteDirOverride(process.env.COPILOT_HOME, join(homedir(), '.copilot'))
    ])
  ],
  findTranscript: ({ providerSessionId, store }) =>
    findCopilotSessionTranscript(store, providerSessionId)
})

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
  return (await COPILOT_TRANSCRIPT_IMPORT.admitTranscriptPath({
    store,
    transcriptPath: candidate
  }))
    ? candidate
    : null
}
