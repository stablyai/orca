import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { PtySpawnOutcome } from '../spawn/spawn-outcome'
import type { PaneSpawnOperation } from './pane-spawn-operation'

export type PaneSpawnReservationResult = {
  id: string
  launchConfig?: SleepingAgentLaunchConfig
  stablePaneOwner?: {
    handle: string
    tabId: string
    leafId: string
  }
} & Partial<PtySpawnResult>

export type PendingRuntimePaneCreate = {
  count: number
  promise: Promise<PaneSpawnReservationResult | undefined>
  resolve: () => void
  /** The terminal the create started, for a view that waited on it (layout-owner build). */
  result?: PaneSpawnReservationResult
  operation?: PaneSpawnOperation
}
export const pendingRuntimePaneCreatesByOwnerKey = new Map<string, PendingRuntimePaneCreate>()

export function makePaneSpawnReservationKey(
  worktreeId: string | undefined,
  connectionId: string | null | undefined,
  paneKey: string | null | undefined
): string | null {
  return paneKey ? JSON.stringify([connectionId ?? null, worktreeId ?? null, paneKey]) : null
}

export type RuntimePaneCreateClaim = (() => void) & {
  acceptOutcome?: (outcome: PtySpawnOutcome, operation: PaneSpawnOperation) => void
}

export function claimRuntimePaneCreate(ownerKey: string): RuntimePaneCreateClaim {
  const existing = pendingRuntimePaneCreatesByOwnerKey.get(ownerKey)
  if (existing) {
    existing.count += 1
    return runtimePaneCreateRelease(ownerKey, existing)
  }
  let resolve!: (result: PaneSpawnReservationResult | undefined) => void
  const claim: PendingRuntimePaneCreate = {
    count: 1,
    promise: new Promise((done) => {
      resolve = done
    }),
    resolve: () => resolve(claim.result)
  }
  pendingRuntimePaneCreatesByOwnerKey.set(ownerKey, claim)
  return runtimePaneCreateRelease(ownerKey, claim)
}

function runtimePaneCreateRelease(ownerKey: string, claim: PendingRuntimePaneCreate) {
  return Object.assign(() => releaseRuntimePaneCreate(ownerKey, claim), {
    acceptOutcome: (outcome: PtySpawnOutcome, operation: PaneSpawnOperation) => {
      if (pendingRuntimePaneCreatesByOwnerKey.get(ownerKey) === claim && !claim.operation) {
        claim.operation = operation
        claim.result = outcome.result
      }
    }
  })
}

export function releaseRuntimePaneCreate(ownerKey: string, claim: PendingRuntimePaneCreate): void {
  if (pendingRuntimePaneCreatesByOwnerKey.get(ownerKey) !== claim) {
    return
  }
  claim.count -= 1
  if (claim.count > 0) {
    return
  }
  pendingRuntimePaneCreatesByOwnerKey.delete(ownerKey)
  claim.resolve()
}
