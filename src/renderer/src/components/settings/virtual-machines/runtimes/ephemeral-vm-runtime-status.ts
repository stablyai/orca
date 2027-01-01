import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { EPHEMERAL_VM_CLEANUP_STOPPED_ERROR } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-destroy-result'
import type { Translate } from '@/i18n/use-translate'

export function hasCleanupFailed(runtime: EphemeralVmRuntimeRecord): boolean {
  return (
    runtime.cleanupStatus === 'failed' ||
    runtime.status === 'cleanup_failed' ||
    (runtime.status === 'cleaned' && runtime.sshTargetId !== undefined)
  )
}

export function isCleanupRunning(runtime: EphemeralVmRuntimeRecord): boolean {
  return runtime.cleanupStatus === 'running' || runtime.status === 'cleanup_pending'
}

export function hasCleanupStopped(runtime: EphemeralVmRuntimeRecord): boolean {
  return (
    runtime.cleanupStatus === 'failed' &&
    runtime.cleanupLastError === EPHEMERAL_VM_CLEANUP_STOPPED_ERROR
  )
}

export function getVisibleEphemeralVmRuntimes(
  runtimes: readonly EphemeralVmRuntimeRecord[]
): EphemeralVmRuntimeRecord[] {
  return runtimes
    .filter((runtime) => runtime.status !== 'cleaned' || runtime.sshTargetId !== undefined)
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
}

export function getEphemeralVmRuntimeStatusLabel(
  runtime: EphemeralVmRuntimeRecord,
  t: Translate
): string {
  if (hasCleanupStopped(runtime)) {
    return t(
      'auto.components.settings.EphemeralVmRuntimesSection.cleanupStopped',
      'Cleanup stopped'
    )
  }
  if (hasCleanupFailed(runtime)) {
    return t('auto.components.settings.EphemeralVmRuntimesSection.cleanupFailed', 'Cleanup failed')
  }
  if (runtime.cleanupStatus === 'running' || runtime.status === 'cleanup_pending') {
    return t(
      'auto.components.settings.EphemeralVmRuntimesSection.cleanupRunning',
      'Cleanup running'
    )
  }
  if (runtime.status === 'provisioning') {
    return t('auto.components.settings.EphemeralVmRuntimesSection.provisioning', 'Provisioning')
  }
  if (runtime.cleanupStatus === 'disabled') {
    return t(
      'auto.components.settings.EphemeralVmRuntimesSection.cleanupDisabled',
      'Cleanup disabled'
    )
  }
  if (runtime.status === 'running') {
    return t('auto.components.settings.EphemeralVmRuntimesSection.running', 'Running')
  }
  if (runtime.status === 'failed') {
    return t('auto.components.settings.EphemeralVmRuntimesSection.failed', 'Failed')
  }
  return runtime.status
}
