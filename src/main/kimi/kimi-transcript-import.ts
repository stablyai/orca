import { dirname, join } from 'node:path'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'
import { readJsonObjectIfExists } from '../ai-vault/discovery/session-json-file'
import {
  kimiPrimaryAgentWirePath,
  readKimiSessionIndexEntries
} from '../ai-vault/scanners/kimi/session-scanner-kimi-paths'

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** Kimi saves each session under `sessions/<workspace folder>/<session id>`; chats and terminals
 *  share it, and the primary agent's `wire.jsonl` holds the conversation. The index names each
 *  session's folder, which also covers Kimi Web's `wm_` folders that no `wd_` scheme derives. */
export const KIMI_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'sessions'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [selectedAccountHomePath],
  findTranscript: async ({ providerSessionId, store }) => {
    if (!SESSION_ID.test(providerSessionId)) {
      return null
    }
    const { map } = await readKimiSessionIndexEntries(join(dirname(store), 'session_index.jsonl'))
    const folder = map.get(providerSessionId)
    if (!folder) {
      return null
    }
    // Kimi's own resume maps the index's record to its folder the same way.
    const statePath = join(store, folder, providerSessionId, 'state.json')
    if (!(await isTranscriptFile(statePath))) {
      return null
    }
    const wire = kimiPrimaryAgentWirePath(statePath, await readJsonObjectIfExists(statePath))
    return (await isTranscriptFile(wire)) ? wire : null
  }
})
