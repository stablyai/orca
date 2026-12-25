import type { TrackedActivity } from './host-live-activity-record'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'

export type LiveActivityCensusRuntime = Pick<
  OrcaRuntimeService,
  'restoreStructuredAgentSessionTabs'
> & {
  readonly sessionTabsInventory: Pick<OrcaRuntimeService['sessionTabsInventory'], 'listInventory'>
}

export async function refreshHostLiveActivityCensus(
  entry: TrackedActivity,
  runtime: LiveActivityCensusRuntime
): Promise<void> {
  const updates = new Map<string, RuntimeMobileSessionTabsResult>()
  entry.collecting = updates
  try {
    await runtime.restoreStructuredAgentSessionTabs()
    const inventory = await runtime.sessionTabsInventory.listInventory(
      entry.principal.deviceId,
      AbortSignal.timeout(5000),
      { includeAgentSenders: false }
    )
    entry.frames = new Map(
      inventory.snapshots.map((frame) => [worktreeIdentityKey(frame.worktree), frame])
    )
    for (const [id, frame] of updates) {
      const previous = entry.frames.get(id)
      if (
        !previous ||
        previous.publicationEpoch !== frame.publicationEpoch ||
        previous.snapshotVersion < frame.snapshotVersion
      ) {
        entry.frames.set(id, frame)
      }
    }
    entry.censusAuthoritative = inventory.authoritative === true
    entry.authoritative = entry.censusAuthoritative
  } catch {
    entry.frames = updates
    entry.authoritative = false
    entry.censusAuthoritative = false
  } finally {
    entry.collecting = undefined
    entry.censusAt = Date.now()
  }
}
