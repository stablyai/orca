import { join } from 'node:path'
import { configuredAdditionalCodexHomePaths } from '../../../ai-vault/discovery/ai-vault-scan-roots'
import { codexArchivedDirForSessionsDir } from '../../../ai-vault/scanners/codex/session-scanner-codex-paths'
import {
  directoryTranscriptImport,
  resumeInvocationAfterMarker,
  type StructuredAgentCliConversations,
  type StructuredAgentSessionHistory,
  type StructuredAgentTranscriptImport
} from '../../../native-chat/conversation-adoption/structured-agent-cli-conversations'
import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { admitTranscriptPath } from '../../../native-chat/transcript-discovery/transcript-path-admission'
import { isArchivedCodexRolloutName } from '../resume/codex-rollout-layout'
import { findCodexThreadRollout } from '../rollouts/codex-store-rollout'

const LIVE_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'sessions'),
  accountHomeCandidates: ({ settings, selectedAccountHomePath }) => [
    selectedAccountHomePath,
    ...(settings.codexManagedAccounts ?? []).map((account) => account.managedHomePath),
    ...configuredAdditionalCodexHomePaths(),
    getOrcaManagedCodexHomePath(),
    getSystemCodexHomePath()
  ],
  findTranscript: ({ providerSessionId, store, launchEnv, strictErrors }) =>
    findCodexThreadRollout(store, providerSessionId, { launchEnv, strictErrors })
})

const CODEX_TRANSCRIPT_IMPORT: StructuredAgentTranscriptImport = {
  ...LIVE_TRANSCRIPT_IMPORT,
  admitTranscriptPath: async ({ store, transcriptPath }) => {
    const live = await LIVE_TRANSCRIPT_IMPORT.admitTranscriptPath({ store, transcriptPath })
    if (live) {
      return live
    }
    const archived = await admitTranscriptPath(
      codexArchivedDirForSessionsDir(store),
      transcriptPath
    )
    return archived && isArchivedCodexRolloutName(archived.relativePath) ? archived.path : null
  }
}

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
