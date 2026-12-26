import {
  getConnectionExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { NO_OBSERVING_PROVIDER_REASON } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { isSshOwnedPtyId } from '../../../session-lifecycle/projection/runtime-owned-pty-id'
import type { RuntimePtyWorktreeRecord } from '../../records/runtime-terminal-state-records'
import type { PtyHost, PtyHostDeps } from '../pty-host-contract'
import type { PtyCensus } from './pty-census'

/** Settles the recorded terminals a listing did not name: ended, out of contact, or missed by the listing. */
export class AbsentPtySettlement {
  constructor(
    private readonly deps: Pick<PtyHostDeps, 'mainSurfaces' | 'records'>,
    private readonly ptyHost: Pick<PtyHost, 'ptyController' | 'ptyLiveness'>,
    private readonly census: PtyCensus
  ) {}

  settleAll(): void {
    const { connectionId } = this.census.request
    for (const pty of this.deps.records.ptysById.values()) {
      const hostId =
        connectionId === undefined || pty.connectionId === connectionId ? hostOf(pty) : null
      if (!hostId) {
        continue
      }
      // An inventory can prove absence only for hosts that actually answered.
      if (!this.census.queriedHostIds.has(hostId)) {
        this.noteUnobserved(pty.ptyId)
      } else if (this.isAbsent(pty)) {
        this.settle(pty)
      }
    }
  }

  private isAbsent(pty: RuntimePtyWorktreeRecord): boolean {
    return (
      !this.census.allLivePtyIds.has(pty.ptyId) &&
      // A pane main owns is no proof its terminal runs: its record decides.
      (this.deps.mainSurfaces.ownsWorkspace(pty.worktreeId) ||
        !this.deps.records.leafExistsForPty(pty.ptyId))
    )
  }

  private settle(pty: RuntimePtyWorktreeRecord): void {
    if (this.lostContactSinceAsked(pty.ptyId)) {
      this.deps.records.setPtyConnected(pty, false)
      return
    }
    const observed = this.hasPty(pty.ptyId)
    if (observed === true) {
      this.keepAddressable(pty)
      return
    }
    this.deps.records.setPtyConnected(pty, false)
    pty.agentSessionOwners = []
    // Registered-provider inventory omits dropped relays: false means observed absence, null means no provider answered.
    if (observed === false) {
      // A restarted relay can omit surviving shells; its session map cannot prove exit.
      this.ptyHost.ptyLiveness.forgetUnlessExited(pty.ptyId)
    } else if (observed === null && isSshOwnedPtyId(pty.ptyId)) {
      this.ptyHost.ptyLiveness.markUnverifiable(pty.ptyId, NO_OBSERVING_PROVIDER_REASON)
    }
  }

  // Why: an SSH spawn can become addressable before an overlapping relay list includes it.
  private keepAddressable(pty: RuntimePtyWorktreeRecord): void {
    this.census.allLivePtyIds.add(pty.ptyId)
    if (this.census.isInTarget(pty.worktreeId)) {
      this.census.addLiveInTarget(pty.ptyId)
    }
    this.deps.records.setPtyConnected(pty, true)
    this.ptyHost.ptyLiveness.markLive(pty.ptyId, this.census.observationWhenAsked)
  }

  private noteUnobserved(ptyId: string): void {
    if (isSshOwnedPtyId(ptyId) && this.hasPty(ptyId) == null) {
      this.ptyHost.ptyLiveness.markUnverifiable(ptyId, NO_OBSERVING_PROVIDER_REASON)
    }
  }

  private lostContactSinceAsked(ptyId: string): boolean {
    const tracked = this.ptyHost.ptyLiveness.tracked(ptyId)
    return (
      tracked !== undefined &&
      tracked.observedAt > this.census.observationWhenAsked &&
      tracked.verdict.status === 'unverifiable'
    )
  }

  private hasPty(ptyId: string): boolean | null | undefined {
    return this.ptyHost.ptyController?.hasPty?.(ptyId)
  }
}

function hostOf(pty: RuntimePtyWorktreeRecord): ExecutionHostId | null {
  const encodedHostId = getPtyExecutionHost(pty.ptyId)
  return encodedHostId === 'foreign'
    ? null
    : (encodedHostId ?? getConnectionExecutionHostId(pty.connectionId))
}
