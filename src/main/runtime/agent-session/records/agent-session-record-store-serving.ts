import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { listenForPairedServerAsksIfWanted } from '../../orchestration/federation/paired-server-asks/paired-server-ask-listening'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { hasPersistedStructuredAgentSessionDatabaseFile } from './persisted-agent-session-database-file'
import { peekOpenedAgentSessionRecordStore } from './agent-session-record-store-slot'

type ServingRuntime = Pick<
  OrcaRuntimeService,
  'openAgentSessionRecordStore' | 'startPullRequestWatches'
> &
  Parameters<typeof listenForPairedServerAsksIfWanted>[0]

function startOldChatHistoryCleanup(runtime: ServingRuntime): void {
  void (async () => {
    // Skip spawning journal SQL workers on profiles that have never created a structured chat DB.
    if (
      !peekOpenedAgentSessionRecordStore() &&
      !(await hasPersistedStructuredAgentSessionDatabaseFile(getProfileUserDataPath()))
    ) {
      return
    }
    await runtime.openAgentSessionRecordStore()
  })().catch((error: unknown) => {
    createStructuredAgentSessionLogger().error(
      'old chat journal: not checked (chat store failed to open)',
      {
        scope: 'old-chat-history-cleanup-open',
        error
      }
    )
  })
}

export function agentSessionRecordStoreHostServing(runtime: ServingRuntime): void {
  if (isHostShuttingDown()) {
    return
  }
  startOldChatHistoryCleanup(runtime)
  runtime.startPullRequestWatches({ admit: true })
  listenForPairedServerAsksIfWanted(runtime)
  // Desktop and headless hosts both serve through here; a naming home a crash or a failed removal
  // left may hold a copy of the agent's login, whatever the naming settings now say.
  void access(join(getProfileUserDataPath(), 'acp-text-task-homes'))
    .then(() => import('../../../acp/text-task/acp-text-task-homes-at-launch'))
    .then(({ sweepAcpTextTaskHomesAtLaunch }) => sweepAcpTextTaskHomesAtLaunch())
    .catch((error: unknown) => {
      if (errnoCodeOrUnknown(error) !== 'ENOENT') {
        console.warn('[acp-text-task] Launch sweep failed:', error)
      }
    })
}
