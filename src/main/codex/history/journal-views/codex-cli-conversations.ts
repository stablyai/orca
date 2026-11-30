import { join } from 'node:path'
import { configuredAdditionalCodexHomePaths } from '../../../ai-vault/discovery/ai-vault-scan-roots'
import { admitCodexAdoptionPath, findCodexAdoptionRollout } from './codex-adoption-rollout'
import {
  directoryTranscriptImport,
  resumeInvocationAfterMarker,
  type StructuredAgentCliConversations,
  type StructuredAgentSessionHistory
} from '../../../native-chat/conversation-adoption/structured-agent-cli-conversations'
import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'

const CODEX_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  admitTranscriptPath: admitCodexAdoptionPath,
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'sessions'),
  accountHomeCandidates: ({ settings, selectedAccountHomePath }) => [
    selectedAccountHomePath,
    ...(settings.codexManagedAccounts ?? []).map((account) => account.managedHomePath),
    ...configuredAdditionalCodexHomePaths(),
    getOrcaManagedCodexHomePath(),
    getSystemCodexHomePath()
  ],
  findTranscript: ({ providerSessionId, store, strictErrors }) =>
    findCodexAdoptionRollout(store, providerSessionId, strictErrors)
})

const CODEX_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['codex'],
  rowSessionId: (link) => link.handle.nativeId,
  // `codex fork` carries no `resume` marker, and Codex has no target-less resume flag.
  parseResumeArgs: (args) => resumeInvocationAfterMarker(args, ['resume'])
}

export const CODEX_CLI_CONVERSATIONS: StructuredAgentCliConversations = {
  transcriptImport: CODEX_TRANSCRIPT_IMPORT,
  sessionHistory: CODEX_SESSION_HISTORY
}
