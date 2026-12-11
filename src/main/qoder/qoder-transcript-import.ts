import { homedir } from 'node:os'
import { join } from 'node:path'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { findClaudeSessionFile } from '../native-chat/transcript-discovery/session-file-resolver-claude-probe'

/** Qoder's builds share Claude's `<projects>/<bucket>/<id>.jsonl` layout under their own config home. */
export function qoderTranscriptImport(defaultConfigDirName: string) {
  return directoryTranscriptImport({
    conversationStore: ({ accountHomePath }) => join(accountHomePath, 'projects'),
    accountHomeCandidates: ({ selectedAccountHomePath }) => [
      ...new Set([selectedAccountHomePath, join(homedir(), defaultConfigDirName)])
    ],
    // Only the selected store is searched; Claude's roots are never a fallback for a Qoder id.
    findTranscript: ({ providerSessionId, store, workspaceCwd, strictErrors }) =>
      findClaudeSessionFile(store, providerSessionId, { cwd: workspaceCwd, strictErrors })
  })
}

export const QODER_TRANSCRIPT_IMPORT = qoderTranscriptImport('.qoder')
