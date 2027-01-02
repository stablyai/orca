import { BoundedMap } from '#shared/collections/bounded-map'
import {
  PACK_INDEX_MAINTENANCE_COOLDOWN_MS,
  PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS,
  PACK_REPACK_COOLDOWN_MS,
  PACK_REPACK_FAILURE_COOLDOWN_MS,
  type PackIndexMaintenanceOutcome,
  type PackRepackMaintenanceOutcome
} from './repo-pack-index-maintenance-policy'
import { runPackRefsPhase } from './repo-pack-refs-phase'
import {
  REF_MAINTENANCE_CLEAN_COOLDOWN_MS,
  REF_MAINTENANCE_FAILURE_COOLDOWN_MS,
  type PackedRefsLockReporter,
  type RefMaintenanceOutcome,
  type RefMaintenanceSpan,
  type RepoRefMaintenanceTarget
} from './repo-ref-maintenance-policy'

export class RepoMaintenanceSchedule {
  private readonly refCooldownUntil = new BoundedMap<string, number>({ maxEntries: 256 })
  private readonly indexCooldownUntil = new BoundedMap<string, number>({ maxEntries: 256 })
  private readonly repackCooldownUntil = new BoundedMap<string, number>({ maxEntries: 256 })
  private readonly severeDueAt = new BoundedMap<string, number>({ maxEntries: 256 })
  // Survives across attempts so an expired standalone repair attempt still retries until confirmed.
  private readonly pendingIndexRepair = new BoundedMap<string, true>({ maxEntries: 256 })

  constructor(private readonly now: () => number) {}

  refDueAt(key: string): number {
    return this.refCooldownUntil.peek(key) ?? 0
  }
  indexDueAt(key: string): number {
    return this.indexCooldownUntil.get(key) ?? 0
  }
  repackDueAt(key: string): number {
    return this.repackCooldownUntil.get(key) ?? 0
  }
  hasPendingIndexRepair(key: string): boolean {
    return this.pendingIndexRepair.has(key)
  }

  dueSnapshot(target: RepoRefMaintenanceTarget) {
    const now = this.now()
    const refDueAt = this.refDueAt(target.key)
    const repackDueAt = target.repackPacks ? this.repackDueAt(target.key) : refDueAt
    const idleDueAt = Math.min(refDueAt, repackDueAt)
    const indexDueAt = target.maintainPackIndex ? this.indexDueAt(target.key) : idleDueAt
    return {
      now,
      refDue: now >= refDueAt,
      repackDue: Boolean(target.repackPacks) && now >= repackDueAt,
      severeDue:
        Boolean(target.repackSeverePacks) && now >= (this.severeDueAt.get(target.key) ?? 0),
      indexDue: Boolean(target.maintainPackIndex) && now >= indexDueAt,
      idleDueAt,
      nextDueAt: Math.min(idleDueAt, indexDueAt)
    }
  }

  postponeIndex(key: string, cooldownMs: number): void {
    this.indexCooldownUntil.set(
      key,
      Math.max(this.indexCooldownUntil.get(key) ?? 0, this.now() + cooldownMs)
    )
  }

  postponeRepack(key: string, cooldownMs: number): void {
    this.repackCooldownUntil.set(
      key,
      Math.max(this.repackCooldownUntil.get(key) ?? 0, this.now() + cooldownMs)
    )
  }

  clear(): void {
    this.refCooldownUntil.clear()
    this.indexCooldownUntil.clear()
    this.repackCooldownUntil.clear()
    this.severeDueAt.clear()
    this.pendingIndexRepair.clear()
  }

  settleRefs(
    key: string,
    span: RefMaintenanceSpan,
    outcome: RefMaintenanceOutcome,
    cooldownMs: number
  ): void {
    span.setAttribute('repo.maintenance_outcome', outcome)
    this.refCooldownUntil.set(
      key,
      Math.max(this.refCooldownUntil.peek(key) ?? 0, this.now() + cooldownMs)
    )
  }

  planDeadlineFollowUp(
    key: string,
    target: RepoRefMaintenanceTarget,
    span: RefMaintenanceSpan,
    packYield?: { duringRepack: boolean; repackDeferred: boolean; needsIndexRetry: boolean }
  ): { kind: 'rearm'; delayMs: number } | { kind: 'defer_activity' } | { kind: 'none' } {
    if (packYield?.duringRepack && target.repackPacks && this.now() >= this.repackDueAt(key)) {
      this.postponeRepack(key, PACK_REPACK_FAILURE_COOLDOWN_MS)
    }
    this.settleRefs(key, span, 'timed_out', REF_MAINTENANCE_FAILURE_COOLDOWN_MS)
    const retry = Boolean(packYield?.needsIndexRetry || this.pendingIndexRepair.has(key))
    const delay = retry ? this.indexDueAt(key) - this.now() : 0
    if (delay > 0) {
      return { kind: 'rearm', delayMs: delay }
    }
    return retry || packYield?.repackDeferred || this.dueSnapshot(target).repackDue
      ? { kind: 'defer_activity' }
      : { kind: 'none' }
  }

  hasEligibleWork(
    target: RepoRefMaintenanceTarget,
    canWriteIdle: boolean,
    canWriteIndex: boolean
  ): boolean {
    const due = this.dueSnapshot(target)
    return (
      (canWriteIdle && (due.refDue || due.repackDue)) ||
      (canWriteIndex && (due.indexDue || (due.repackDue && due.severeDue)))
    )
  }

  async probeOptOut(
    target: RepoRefMaintenanceTarget,
    signal: AbortSignal,
    span: RefMaintenanceSpan,
    canWrite: () => boolean
  ): Promise<boolean | { error: unknown }> {
    try {
      if (!(await target.isOptedOut?.(signal)) || signal.aborted || !canWrite()) {
        return false
      }
      this.postponeIndex(target.key, REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
      this.postponeRepack(target.key, REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
      this.settleRefs(target.key, span, 'opted_out', REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
      return true
    } catch (error) {
      span.setAttribute('repo.maintenance_error', String(error))
      span.setAttribute('repo.maintenance_outcome', 'failed' satisfies RefMaintenanceOutcome)
      return { error }
    }
  }

  async maintain(
    target: RepoRefMaintenanceTarget,
    signal: AbortSignal,
    span: RefMaintenanceSpan,
    canWrite: () => boolean
  ): Promise<PackIndexMaintenanceOutcome | void> {
    if (!target.maintainPackIndex || this.now() < this.indexDueAt(target.key)) {
      return
    }
    const outcome = await target.maintainPackIndex(
      signal,
      span,
      canWrite,
      this.pendingIndexRepair.has(target.key)
    )
    if (outcome === 'written') {
      this.pendingIndexRepair.delete(target.key)
    }
    if (signal.aborted || outcome === 'deferred') {
      return outcome
    }
    if (outcome !== 'written' && !canWrite()) {
      return 'deferred'
    }
    const cooldown =
      outcome === 'failed' || outcome === 'probe_timed_out'
        ? PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS
        : outcome === 'opted_out' || outcome === 'protected'
          ? REF_MAINTENANCE_CLEAN_COOLDOWN_MS
          : PACK_INDEX_MAINTENANCE_COOLDOWN_MS
    if (outcome === 'opted_out' || outcome === 'protected') {
      this.pendingIndexRepair.delete(target.key)
    }
    this.postponeIndex(target.key, cooldown)
    return outcome
  }

  async repackPacks(
    target: RepoRefMaintenanceTarget,
    signal: AbortSignal,
    span: RefMaintenanceSpan,
    canWrite: () => boolean,
    severeOnly = false
  ): Promise<PackRepackMaintenanceOutcome | void> {
    const runner = severeOnly ? target.repackSeverePacks : target.repackPacks
    if (!runner || this.now() < this.repackDueAt(target.key)) {
      return
    }
    const outcome = await runner(signal, span, canWrite)
    // Preserve failure and no-progress cooldowns even if superseded or activity began after the writer launched.
    if (outcome === 'failed' || outcome === 'no_progress' || outcome === 'probe_timed_out') {
      this.postponeRepack(target.key, PACK_REPACK_FAILURE_COOLDOWN_MS)
      return outcome
    }
    if (outcome === 'repacked') {
      this.pendingIndexRepair.delete(target.key)
      this.postponeRepack(target.key, PACK_REPACK_COOLDOWN_MS)
      // Geometric maintenance wrote (and repaired for promisor repos) MIDX when enabled.
      this.postponeIndex(target.key, PACK_INDEX_MAINTENANCE_COOLDOWN_MS)
      return outcome
    }
    if (outcome === 'repacked_unindexed') {
      this.postponeRepack(target.key, PACK_REPACK_COOLDOWN_MS)
      // Clear any earlier MIDX success cooldown and persist pending repair across attempts.
      this.indexCooldownUntil.delete(target.key)
      this.pendingIndexRepair.set(target.key, true)
      return outcome
    }
    if (signal.aborted || outcome === 'deferred' || !canWrite()) {
      return 'deferred'
    }
    if (outcome === 'below_severe_threshold') {
      // Recheck on the index cadence without delaying ordinary repacks once the agent goes idle.
      this.severeDueAt.set(target.key, this.now() + PACK_INDEX_MAINTENANCE_COOLDOWN_MS)
      return outcome
    }
    this.postponeRepack(target.key, REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
    return outcome
  }

  async runPackPhases(
    target: RepoRefMaintenanceTarget,
    signal: AbortSignal,
    span: RefMaintenanceSpan,
    canWrite: () => boolean,
    canWritePackIndex: () => boolean
  ): Promise<
    | { yielded: true; duringRepack: boolean; repackDeferred: boolean; needsIndexRetry: boolean }
    | {
        yielded: false
        repackOutcome: PackRepackMaintenanceOutcome | void
        indexOutcome: PackIndexMaintenanceOutcome | void
        needsIndexRetry: boolean
        nonRefOutcome: RefMaintenanceOutcome
      }
  > {
    const repackYield = (outcome: PackRepackMaintenanceOutcome | void) => ({
      yielded: true as const,
      duringRepack: outcome !== 'deferred' && outcome !== 'repacked_unindexed',
      repackDeferred: outcome === 'deferred',
      needsIndexRetry: this.pendingIndexRepair.has(target.key)
    })
    const indexYield = (repackDeferred: boolean) => ({
      yielded: true as const,
      duringRepack: false,
      repackDeferred,
      needsIndexRetry: this.pendingIndexRepair.has(target.key)
    })
    let ranNormalRepack = false
    let repackOutcome: PackRepackMaintenanceOutcome | void = undefined
    if (canWrite()) {
      ranNormalRepack = true
      repackOutcome = await this.repackPacks(target, signal, span, canWrite, false)
    } else if (canWritePackIndex() && this.dueSnapshot(target).severeDue) {
      repackOutcome = await this.repackPacks(target, signal, span, canWritePackIndex, true)
    }
    if (signal.aborted || (repackOutcome === 'deferred' && !canWritePackIndex())) {
      return repackYield(repackOutcome)
    }
    let indexOutcome = await this.maintain(target, signal, span, canWritePackIndex)
    if (indexOutcome === 'deferred' || signal.aborted) {
      return indexYield(repackOutcome === 'deferred')
    }
    if (!ranNormalRepack && canWrite()) {
      repackOutcome = await this.repackPacks(target, signal, span, canWrite, false)
      if (repackOutcome === 'deferred' || signal.aborted) {
        return repackYield(repackOutcome)
      }
      if (repackOutcome === 'repacked_unindexed') {
        indexOutcome = await this.maintain(target, signal, span, canWritePackIndex)
        if (indexOutcome === 'deferred' || signal.aborted) {
          return indexYield(false)
        }
      }
    }
    return {
      yielded: false,
      repackOutcome,
      indexOutcome,
      needsIndexRetry: this.pendingIndexRepair.has(target.key),
      nonRefOutcome:
        repackOutcome === 'repacked' || repackOutcome === 'repacked_unindexed'
          ? 'repacked'
          : indexOutcome !== undefined
            ? 'index_only'
            : 'repack_checked'
    }
  }

  packRefs(
    target: RepoRefMaintenanceTarget,
    lockGate: PackedRefsLockReporter,
    looseRefThreshold: number,
    signal: AbortSignal,
    span: RefMaintenanceSpan,
    canWrite: () => boolean
  ): Promise<'done' | 'yield'> {
    return runPackRefsPhase({
      target,
      lockGate,
      looseRefThreshold,
      signal,
      span,
      canWrite,
      now: this.now,
      settleRefs: (outcome, cooldownMs) => this.settleRefs(target.key, span, outcome, cooldownMs)
    })
  }
}
