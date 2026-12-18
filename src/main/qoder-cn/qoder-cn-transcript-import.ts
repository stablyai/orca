import { homedir } from 'node:os'
import { join } from 'node:path'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { findClaudeSessionFile } from '../native-chat/transcript-discovery/session-file-resolver-claude-probe'

/** Qoder CN uses Claude's project-bucket JSONL layout, under its own account home. */
export const QODER_CN_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'projects'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [
    ...new Set([selectedAccountHomePath, join(homedir(), '.qoder-cn')])
  ],
  findTranscript: ({ providerSessionId, store, workspaceCwd, strictErrors }) =>
    findClaudeSessionFile(store, providerSessionId, {
      // Read only the selected host's account; reuse the bucket layout, not Claude account routing.
      cwd: workspaceCwd,
      strictErrors
    })
})
