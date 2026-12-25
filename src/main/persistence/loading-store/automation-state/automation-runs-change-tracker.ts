import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import type { AutomationRunsPatchInput } from '../../profile-state/automation-runs/profile-state-automation-runs-model'

export type AutomationRunsDelta = {
  readonly deletes?: readonly string[]
  readonly updates?: readonly AutomationRun[]
  readonly appends?: readonly AutomationRun[]
}

export type AutomationRunsRestoreToken =
  | {
      readonly kind: 'patch'
      readonly patch: AutomationRunsPatchInput
      readonly hasChanges: boolean
    }
  | {
      readonly kind: 'replace'
    }

export type CapturedAutomationRunsWrite =
  | {
      readonly kind: 'patch'
      readonly patch: AutomationRunsPatchInput
      readonly hasChanges: boolean
    }
  | {
      readonly kind: 'replace'
      readonly runs: readonly AutomationRun[]
    }

const unchangedLoadedRunArrays = new WeakSet<readonly AutomationRun[]>()
const malformedLoadedRunArrays = new WeakSet<readonly AutomationRun[]>()

export function markLoadedAutomationRunsUnchanged(runs: readonly AutomationRun[]): void {
  unchangedLoadedRunArrays.add(runs)
}

export function consumeLoadedAutomationRunsUnchanged(runs: readonly AutomationRun[]): boolean {
  return unchangedLoadedRunArrays.delete(runs)
}

export function markLoadedAutomationRunsMalformed(runs: readonly AutomationRun[]): void {
  malformedLoadedRunArrays.add(runs)
}

export function consumeLoadedAutomationRunsMalformed(runs: readonly AutomationRun[]): boolean {
  return malformedLoadedRunArrays.delete(runs)
}

export function replaceAutomationRunById(
  runs: readonly AutomationRun[],
  runId: string,
  updated: AutomationRun
): { nextRuns: AutomationRun[]; delta: AutomationRunsDelta | null } {
  let replacedCount = 0
  const nextRuns = runs.map((run) => (run.id === runId ? ((replacedCount += 1), updated) : run))
  const validId = typeof runId === 'string' && typeof updated?.id === 'string'
  return { nextRuns, delta: validId && replacedCount === 1 ? { updates: [updated] } : null }
}

export function computeUpdatedRunsDelta(
  updatedRuns: readonly AutomationRun[]
): AutomationRunsDelta | null {
  if (updatedRuns.length === 0) {
    return {}
  }
  const seen = new Set<string>()
  for (const run of updatedRuns) {
    if (typeof run?.id !== 'string' || seen.has(run.id)) {
      return null
    }
    seen.add(run.id)
  }
  return { updates: updatedRuns }
}

export function computeCreatedAutomationRunDelta(
  previousRuns: readonly AutomationRun[] | undefined,
  nextRuns: readonly AutomationRun[],
  createdRun: AutomationRun
): AutomationRunsDelta | null {
  if (typeof createdRun?.id !== 'string') {
    return null
  }
  const existingRuns = previousRuns ?? []
  const keptIds = new Set(nextRuns.map((entry) => entry.id))
  const evictedIds: string[] = []
  const seenPreviousIds = new Set<string>()
  for (const entry of existingRuns) {
    if (
      typeof entry?.id !== 'string' ||
      seenPreviousIds.has(entry.id) ||
      entry.id === createdRun.id
    ) {
      return null
    }
    seenPreviousIds.add(entry.id)
    if (!keptIds.has(entry.id)) {
      evictedIds.push(entry.id)
    }
  }
  if (
    !keptIds.has(createdRun.id) ||
    nextRuns.length !== existingRuns.length + 1 - evictedIds.length
  ) {
    return null
  }
  return { deletes: evictedIds, appends: [createdRun] }
}

export function hasDuplicateAutomationRunIds(runs: readonly AutomationRun[]): boolean {
  const seen = new Set<string>()
  for (const run of runs) {
    if (typeof run?.id !== 'string' || seen.has(run.id)) {
      return true
    }
    seen.add(run.id)
  }
  return false
}

/**
 * Tracks per-run-id mutations since the last committed state with no client-side history snapshot.
 * A WeakRef detects untracked array replacements without retaining superseded run arrays.
 */
export class AutomationRunsChangeTracker {
  private mode: 'clean' | 'patch' | 'replace' = 'replace'
  private loadMalformed = false
  private trackedRuns: WeakRef<readonly AutomationRun[]> | undefined
  private readonly deletes = new Set<string>()
  private readonly updates = new Map<string, AutomationRun>()
  private readonly appends = new Map<string, AutomationRun>()

  markClean(runs: readonly AutomationRun[]): void {
    this.mode = 'clean'
    this.trackedRuns = new WeakRef(runs)
    this.deletes.clear()
    this.updates.clear()
    this.appends.clear()
  }

  initializeFromLoad(
    unchangedAtLoad: boolean,
    runs: readonly AutomationRun[],
    malformedAtLoad = false
  ): void {
    this.loadMalformed = malformedAtLoad
    if (unchangedAtLoad) {
      this.markClean(runs)
    } else {
      this.markReplace()
    }
  }

  isLoadUnverified(): boolean {
    return this.loadMalformed
  }

  markReplace(): void {
    this.mode = 'replace'
    this.trackedRuns = undefined
    this.deletes.clear()
    this.updates.clear()
    this.appends.clear()
  }

  hasPendingPatch(): boolean {
    return this.mode === 'patch'
  }

  isTracking(runs: readonly AutomationRun[]): boolean {
    return this.mode !== 'replace' && this.trackedRuns?.deref() === runs
  }

  recordDeltaOrReplace(
    delta: AutomationRunsDelta | null,
    previousRuns: readonly AutomationRun[] | undefined,
    nextRuns: readonly AutomationRun[],
    dirtyDomains?: Set<string> | null
  ): void {
    if (delta === null) {
      this.markReplace()
      dirtyDomains?.add('automationRuns')
      return
    }
    this.recordDelta(delta, previousRuns, nextRuns)
    if (
      dirtyDomains &&
      ((delta.deletes?.length ?? 0) > 0 ||
        (delta.updates?.length ?? 0) > 0 ||
        (delta.appends?.length ?? 0) > 0)
    ) {
      dirtyDomains.add('automationRuns')
    }
  }

  recordDelta(
    delta: AutomationRunsDelta,
    previousRuns: readonly AutomationRun[] | undefined,
    nextRuns: readonly AutomationRun[]
  ): void {
    if (this.mode === 'replace' || this.trackedRuns?.deref() !== previousRuns) {
      this.markReplace()
      return
    }
    if (!this.applyDelta(delta)) {
      this.markReplace()
      return
    }
    this.trackedRuns = new WeakRef(nextRuns)
    this.mode =
      this.deletes.size > 0 || this.updates.size > 0 || this.appends.size > 0 ? 'patch' : 'clean'
  }

  capture(currentRuns: readonly AutomationRun[]): CapturedAutomationRunsWrite {
    if (this.mode === 'replace' || this.trackedRuns?.deref() !== currentRuns) {
      this.markReplace()
      return { kind: 'replace', runs: currentRuns }
    }
    const patch: AutomationRunsPatchInput = {
      deletes: [...this.deletes],
      updates: [...this.updates.values()],
      appends: [...this.appends.values()]
    }
    const hasChanges =
      patch.deletes.length > 0 || patch.updates.length > 0 || patch.appends.length > 0
    this.markClean(currentRuns)
    return { kind: 'patch', patch, hasChanges }
  }

  /** Called after a full replacement commits so unique-ID histories return to keyed row patches. */
  acknowledgeReplace(
    savedRuns: readonly AutomationRun[] | WeakRef<readonly AutomationRun[]>,
    currentRuns: readonly AutomationRun[]
  ): void {
    const saved = savedRuns instanceof WeakRef ? savedRuns.deref() : savedRuns
    if (saved === currentRuns && !hasDuplicateAutomationRunIds(saved)) {
      this.markClean(currentRuns)
    } else {
      this.markReplace()
    }
  }

  /** Restore a failed write's delta ahead of any tracked edits that arrived while it was in flight. */
  restore(
    captured: AutomationRunsRestoreToken,
    currentRuns: readonly AutomationRun[],
    indeterminate: boolean
  ): void {
    if (
      indeterminate ||
      captured.kind === 'replace' ||
      this.mode === 'replace' ||
      this.trackedRuns?.deref() !== currentRuns
    ) {
      this.markReplace()
      return
    }
    const newer: AutomationRunsDelta = {
      deletes: [...this.deletes],
      updates: [...this.updates.values()],
      appends: [...this.appends.values()]
    }
    this.deletes.clear()
    this.updates.clear()
    this.appends.clear()
    const capturedDelta: AutomationRunsDelta = {
      deletes: captured.patch.deletes,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: captured patches always originate from AutomationRun instances recorded in this tracker.
      updates: captured.patch.updates as readonly AutomationRun[],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: captured patches always originate from AutomationRun instances recorded in this tracker.
      appends: captured.patch.appends as readonly AutomationRun[]
    }
    if (!this.applyDelta(capturedDelta) || !this.applyDelta(newer)) {
      this.markReplace()
      return
    }
    this.trackedRuns = new WeakRef(currentRuns)
    this.mode =
      this.deletes.size > 0 || this.updates.size > 0 || this.appends.size > 0 ? 'patch' : 'clean'
  }

  private applyDelta(delta: AutomationRunsDelta): boolean {
    if (delta.deletes) {
      for (const id of delta.deletes) {
        if (typeof id !== 'string') {
          return false
        }
        if (this.appends.has(id)) {
          this.appends.delete(id)
        } else {
          this.updates.delete(id)
          this.deletes.add(id)
        }
      }
    }
    if (delta.updates) {
      for (const run of delta.updates) {
        if (typeof run?.id !== 'string') {
          return false
        }
        if (this.appends.has(run.id)) {
          this.appends.set(run.id, run)
        } else if (this.deletes.has(run.id)) {
          return false
        } else {
          this.updates.set(run.id, run)
        }
      }
    }
    if (delta.appends) {
      for (const run of delta.appends) {
        if (typeof run?.id !== 'string') {
          return false
        }
        if (this.appends.has(run.id) || this.updates.has(run.id)) {
          return false
        }
        this.appends.set(run.id, run)
      }
    }
    return true
  }
}
