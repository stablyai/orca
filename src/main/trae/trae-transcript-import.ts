import { join } from 'node:path'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { findHostSessionFile } from '../native-chat/transcript-discovery/session-file-host-lookup'

export const TRAE_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'cli', 'sessions'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [selectedAccountHomePath],
  findTranscript: ({ providerSessionId, store, workspaceCwd, strictErrors }) =>
    findHostSessionFile('trae', store, providerSessionId, { cwd: workspaceCwd, strictErrors })
})
