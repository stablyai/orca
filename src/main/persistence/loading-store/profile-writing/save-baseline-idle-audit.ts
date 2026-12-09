import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { markNonLayoutSessionWrite } from './primary-state-write-runtime'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import type { PrimaryStateWriteOperationsRuntime } from './primary-state-write-runtime'
import {
  SAVE_BASELINE_INITIAL_SEED_BUDGET_MS,
  SAVE_BASELINE_SLICE_BUDGET_MS
} from './workspace-session-save-baseline-entry-hash'

export function clearSaveBaselineAuditTimer(
  runtime: Pick<PrimaryStateWriteOperationsRuntime, 'saveBaselineAuditTimer'>
): void {
  if (runtime.saveBaselineAuditTimer) {
    clearTimeout(runtime.saveBaselineAuditTimer)
    runtime.saveBaselineAuditTimer = null
  }
}

function isIdleAuditBlocked(runtime: PrimaryStateWriteOperationsRuntime): boolean {
  return (
    runtime.writesFrozen ||
    runtime.quitPending ||
    runtime.quitFlushStarted ||
    runtime.profileMaintenancePending ||
    runtime.pendingWrite !== null ||
    runtime.writeTimer !== null
  )
}

function armIdleAuditTimer(
  context: PrimaryStateWriteOperationsContext,
  enqueueRepairWrite: () => void
): void {
  const { runtime, serialization } = context
  const timer = setTimeout(() => {
    runtime.saveBaselineAuditTimer = null
    if (isIdleAuditBlocked(runtime)) {
      return
    }
    const session = serialization.sessionSaveBaseline.createIdleAuditor()
    if (!session) {
      return
    }
    const stepAudit = (): void => {
      runtime.saveBaselineAuditTimer = null
      if (
        isIdleAuditBlocked(runtime) ||
        serialization.sessionSaveBaseline.currentEpoch !== session.epoch
      ) {
        return
      }
      const result = session.auditor.runSlice(SAVE_BASELINE_SLICE_BUDGET_MS)
      if (!result.done) {
        const next = setTimeout(stepAudit, 0)
        next.unref?.()
        runtime.saveBaselineAuditTimer = next
        return
      }
      const mismatched = serialization.sessionSaveBaseline.handleIdleAuditMismatches(
        result.mismatchedDomains,
        session.epoch
      )
      if (mismatched.length === 0) {
        return
      }
      if (runtime.dirtyProfileStateDomains !== null) {
        for (const domain of mismatched) {
          runtime.dirtyProfileStateDomains.add(domain)
        }
      }
      runtime.writeGeneration += 1
      markNonLayoutSessionWrite(runtime, mismatched)
      enqueueRepairWrite()
    }
    stepAudit()
  }, runtime.saveBaselineIdleAuditMs)
  timer.unref?.()
  runtime.saveBaselineAuditTimer = timer
}

/**
 * Shipped-build idle self-healing walk: seeds leaf entry hashes in bounded slices off the hot path,
 * then runs a time-sliced idle audit catching both container-level and in-entry in-place mutations.
 */
export function scheduleSaveBaselineAudit(
  context: PrimaryStateWriteOperationsContext,
  enqueueRepairWrite: () => void
): void {
  const { runtime, serialization } = context
  clearSaveBaselineAuditTimer(runtime)
  if (
    !ORCA_LAYOUT_OWNER_IS_MAIN ||
    !serialization.sessionSaveBaseline.isSelfHealMode ||
    !serialization.sessionSaveBaseline.hasAcknowledgedContainers() ||
    runtime.writesFrozen ||
    runtime.quitPending ||
    runtime.quitFlushStarted ||
    runtime.profileMaintenancePending
  ) {
    return
  }
  const seedSession = serialization.sessionSaveBaseline.createEntryHashSeeder()
  if (seedSession) {
    const first = seedSession.seeder.runSlice(SAVE_BASELINE_INITIAL_SEED_BUDGET_MS)
    serialization.sessionSaveBaseline.markEntryHashesSeeded(first.seededDomains, seedSession.epoch)
    if (!first.done) {
      const stepSeed = (): void => {
        runtime.saveBaselineAuditTimer = null
        if (
          isIdleAuditBlocked(runtime) ||
          serialization.sessionSaveBaseline.currentEpoch !== seedSession.epoch
        ) {
          return
        }
        const nextResult = seedSession.seeder.runSlice(SAVE_BASELINE_SLICE_BUDGET_MS)
        serialization.sessionSaveBaseline.markEntryHashesSeeded(
          nextResult.seededDomains,
          seedSession.epoch
        )
        if (!nextResult.done) {
          const next = setTimeout(stepSeed, 0)
          next.unref?.()
          runtime.saveBaselineAuditTimer = next
          return
        }
        armIdleAuditTimer(context, enqueueRepairWrite)
      }
      const next = setTimeout(stepSeed, 0)
      next.unref?.()
      runtime.saveBaselineAuditTimer = next
      return
    }
  }
  armIdleAuditTimer(context, enqueueRepairWrite)
}

/** Re-arm sliced entry-hash seeding and idle auditing once an aborted quit returns to normal operation. */
export function resumeSaveBaselineAuditIfIdle(
  context: PrimaryStateWriteOperationsContext,
  enqueueRepairWrite: () => void
): void {
  const { runtime } = context
  if (runtime.pendingWrite !== null || runtime.writeTimer !== null) {
    return
  }
  scheduleSaveBaselineAudit(context, enqueueRepairWrite)
}
