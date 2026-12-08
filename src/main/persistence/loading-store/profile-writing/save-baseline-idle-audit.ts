import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import type { PrimaryStateWriteOperationsRuntime } from './primary-state-write-runtime'

export function clearSaveBaselineAuditTimer(
  runtime: Pick<PrimaryStateWriteOperationsRuntime, 'saveBaselineAuditTimer'>
): void {
  if (runtime.saveBaselineAuditTimer) {
    clearTimeout(runtime.saveBaselineAuditTimer)
    runtime.saveBaselineAuditTimer = null
  }
}

/** Shipped-build idle self-healing walk: detects in-place container edits missed between periodic audits. */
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
    runtime.quitFlushStarted ||
    runtime.profileMaintenancePending
  ) {
    return
  }
  const timer = setTimeout(() => {
    runtime.saveBaselineAuditTimer = null
    if (
      runtime.writesFrozen ||
      runtime.quitFlushStarted ||
      runtime.profileMaintenancePending ||
      runtime.pendingWrite !== null ||
      runtime.writeTimer !== null
    ) {
      return
    }
    const mismatched = serialization.sessionSaveBaseline.auditAcknowledged()
    if (mismatched.length === 0) {
      return
    }
    if (runtime.dirtyProfileStateDomains !== null) {
      for (const domain of mismatched) {
        runtime.dirtyProfileStateDomains.add(domain)
      }
    }
    runtime.writeGeneration += 1
    enqueueRepairWrite()
  }, runtime.saveBaselineIdleAuditMs)
  timer.unref?.()
  runtime.saveBaselineAuditTimer = timer
}
