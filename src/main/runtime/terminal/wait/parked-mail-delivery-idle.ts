import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'

/** The pre-adoption status a delivery-only idle overwrote, so a refused write can reopen it. */
export type DeliveryIdleSnapshot = {
  pty: RuntimePtyWorktreeRecord
  before: {
    status: RuntimePtyWorktreeRecord['lastAgentStatus']
    observedLive: boolean
    startedAt: number | null
    endedTurn: RuntimePtyWorktreeRecord['lastAgentStatusEndedTurn']
    permissionHookedAt: number | undefined
  }
  leaves: {
    leafId: string
    status: RuntimeLeafRecord['lastAgentStatus']
    observedLive: RuntimeLeafRecord['lastAgentStatusObservedLive']
  }[]
  /** Live status observation sequence when the idle was written; a newer one outranks the rollback. */
  observedAt: number | null
}

export function captureDeliveryIdle(
  pty: RuntimePtyWorktreeRecord,
  leaves: readonly RuntimeLeafRecord[]
): DeliveryIdleSnapshot {
  return {
    pty,
    before: {
      status: pty.lastAgentStatus,
      observedLive: pty.lastAgentStatusObservedLive,
      startedAt: pty.lastAgentStatusStartedAtEpochMs,
      endedTurn: pty.lastAgentStatusEndedTurn,
      permissionHookedAt: pty.permissionWaitHookedAfterEpochMs
    },
    leaves: leaves.map((leaf) => ({
      leafId: leaf.leafId,
      status: leaf.lastAgentStatus,
      observedLive: leaf.lastAgentStatusObservedLive
    })),
    observedAt: pty.lastAgentStatusObservationSequence ?? null
  }
}

/** Delivery-only idle: never publish prompt-lifecycle, observe-edge or working-clock evidence. */
export function writeDeliveryIdle(
  pty: RuntimePtyWorktreeRecord,
  leaves: readonly RuntimeLeafRecord[]
): void {
  const before = pty.lastAgentStatus
  for (const leaf of leaves) {
    leaf.lastAgentStatus = 'idle'
    leaf.lastAgentStatusObservedLive = true
  }
  pty.lastAgentStatus = 'idle'
  pty.lastAgentStatusObservedLive = true
  pty.permissionWaitHookedAfterEpochMs = undefined
  if (before !== 'idle') {
    pty.lastAgentStatusStartedAtEpochMs = Date.now()
  }
  if (before === 'working' || before === 'idle') {
    pty.lastAgentStatusEndedTurn = before === 'working'
  }
}

export function restoreDeliveryIdle(
  pty: RuntimePtyWorktreeRecord,
  leaves: readonly RuntimeLeafRecord[],
  snapshot: DeliveryIdleSnapshot
): void {
  // A newer live observation (or a changed status) outranks the adopted idle; never clobber it.
  if (
    (pty.lastAgentStatusObservationSequence ?? null) !== snapshot.observedAt ||
    pty.lastAgentStatus !== 'idle' ||
    !pty.lastAgentStatusObservedLive ||
    leaves.some((leaf) => leaf.lastAgentStatus !== 'idle' || !leaf.lastAgentStatusObservedLive)
  ) {
    return
  }
  const { before } = snapshot
  pty.lastAgentStatus = before.status
  pty.lastAgentStatusObservedLive = before.observedLive
  pty.lastAgentStatusStartedAtEpochMs = before.startedAt
  pty.lastAgentStatusEndedTurn = before.endedTurn
  pty.permissionWaitHookedAfterEpochMs = before.permissionHookedAt
  const savedById = new Map(snapshot.leaves.map((saved) => [saved.leafId, saved]))
  for (const leaf of leaves) {
    const saved = savedById.get(leaf.leafId) ?? before
    leaf.lastAgentStatus = saved.status
    leaf.lastAgentStatusObservedLive = saved.observedLive
  }
}
