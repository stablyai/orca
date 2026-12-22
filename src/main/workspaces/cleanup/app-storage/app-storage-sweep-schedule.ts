import type { WorkspaceCleanupRunTrigger } from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import {
  PNPM_STORE_PRUNE_INTERVAL_MS,
  sweepDisposableAppStorage,
  type AppStorageSweepResult
} from './app-storage-cleanup'

export class AppStorageSweepSchedule {
  private lastPnpmPruneAt = 0

  constructor(private readonly signal: AbortSignal) {}

  async sweepIfDue(
    trigger: WorkspaceCleanupRunTrigger,
    now: number,
    rulesEnabled: boolean
  ): Promise<AppStorageSweepResult | undefined> {
    if (this.signal.aborted || (trigger !== 'run-now' && trigger !== 'cli' && !rulesEnabled)) {
      return undefined
    }
    const prunePnpmStore =
      trigger === 'run-now' ||
      trigger === 'cli' ||
      now - this.lastPnpmPruneAt >= PNPM_STORE_PRUNE_INTERVAL_MS
    try {
      const store = getStructuredAgentSessionHost()?.deps.store
      const activeSessionIds =
        store && !store.readOnly
          ? new Set(store.listRecords().map((record) => record.sessionId))
          : null
      const result = await sweepDisposableAppStorage({
        userDataPath: getProfileUserDataPath(),
        activeSessionIds,
        now,
        prunePnpmStore,
        signal: this.signal
      })
      if (prunePnpmStore) {
        this.lastPnpmPruneAt = now
      }
      return result.removed > 0 || result.freedBytes > 0 ? result : undefined
    } catch {
      return undefined
    }
  }
}
