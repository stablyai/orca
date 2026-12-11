import type { OrcaRuntimeService } from '../../orca-runtime'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { listenForPairedServerAsksIfWanted } from '../../orchestration/federation/paired-server-asks/paired-server-ask-listening'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { journalDatabasePath } from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { legacyCompanionsPresent } from '../../../native-chat/agent-session-journal/journal-legacy-retirement-files'
import { peekOpenedAgentSessionRecordStore } from './agent-session-record-store-slot'
import { hasPersistedStructuredAgentSessionDatabaseFile } from './persisted-agent-session-database-file'

type ServingRuntime = Pick<
  OrcaRuntimeService,
  'openAgentSessionRecordStore' | 'startPullRequestWatches'
> &
  Parameters<typeof listenForPairedServerAsksIfWanted>[0]

async function startOldChatHistoryCleanup(runtime: ServingRuntime): Promise<void> {
  if (peekOpenedAgentSessionRecordStore() !== null) {
    return
  }
  // Skip spawning journal writer + reader utility process on empty profiles with no persisted chat DB or legacy files.
  const stateDirectory = getProfileUserDataPath()
  const hasPersisted =
    (await hasPersistedStructuredAgentSessionDatabaseFile(stateDirectory)) ||
    (await legacyCompanionsPresent(journalDatabasePath(stateDirectory)))
  if (!hasPersisted || isHostShuttingDown()) {
    return
  }
  await runtime.openAgentSessionRecordStore()
}

export function agentSessionRecordStoreHostServing(runtime: ServingRuntime): void {
  if (isHostShuttingDown()) {
    return
  }
  void startOldChatHistoryCleanup(runtime).catch((error: unknown) => {
    createStructuredAgentSessionLogger().error(
      'old chat journal: not checked (chat store failed to open)',
      {
        scope: 'old-chat-history-cleanup-open',
        error
      }
    )
  })
  runtime.startPullRequestWatches({ admit: true })
  listenForPairedServerAsksIfWanted(runtime)
  // Desktop and headless hosts both serve through here; a naming home a crash or a failed removal
  // left may hold a copy of the agent's login, whatever the naming settings now say.
  void import('../../../acp/text-task/acp-text-task-homes-at-launch')
    .then(({ sweepAcpTextTaskHomesAtLaunch }) => sweepAcpTextTaskHomesAtLaunch())
    .catch((error: unknown) => console.warn('[acp-text-task] Launch sweep failed:', error))
}
