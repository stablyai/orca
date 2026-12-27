import type { TeammateHomeBots } from './agent-session-record-home-names'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { withPRWatchRecovery } from '../lifecycle/pr-watch-runtime'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import {
  createStructuredAgentSessionLogger,
  neverThrowingStructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  openPersistedAgentSessionRecordStore,
  type AgentSessionRecordStoreLocation
} from './agent-session-record-store-slot'

/** One startup's saved-chat probe and open attempt; startup restoration consumes it once. */
export type AgentSessionRecordStoreStartupOpen = {
  legacySessionTabIds: readonly string[]
  /** False skips host installation for a chat-free profile. */
  opened: Promise<boolean>
}

export function localAgentSessionRecordStoreLocation(
  legacySessionTabIds: readonly string[],
  teammateHomeBots: TeammateHomeBots,
  retentionIdleBeforeMs?: () => number | null
): AgentSessionRecordStoreLocation {
  return withPRWatchRecovery({
    stateDirectory: getProfileUserDataPath(),
    legacySessionTabIds,
    teammateHomeBots,
    hostId: LOCAL_EXECUTION_HOST_ID,
    logger: neverThrowingStructuredAgentSessionLogger(createStructuredAgentSessionLogger()),
    ...(retentionIdleBeforeMs ? { retentionIdleBeforeMs } : {})
  })
}

/** Opens saved chats early; old-history cleanup on empty profiles depends on the serving open. */
export function startLocalAgentSessionRecordStoreOpen(
  location: AgentSessionRecordStoreLocation,
  maintenanceAfter: Promise<void>
): AgentSessionRecordStoreStartupOpen {
  const { legacySessionTabIds } = location
  const opened = openPersistedAgentSessionRecordStore({ ...location, maintenanceAfter })
  // Restoration reads the outcome; the open already logs and records its own refusal.
  opened.catch(() => {})
  return { legacySessionTabIds, opened }
}
