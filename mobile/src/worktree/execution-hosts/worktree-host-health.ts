import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  getSshConnectionHealth,
  type ExecutionHostHealth,
  type ExecutionHostVmState
} from '../../../../src/shared/execution-host/execution-host-health'
import { sshTargetSummaryHostId } from '../../../../src/shared/worktree/row-display/host-context-labels'
import type { Translate } from '../../i18n/mobile-i18n'
import { isSshConnectionStatus } from '../../transport/connection/ssh-connection-status-arms'

// Mirror desktop SSH health; older hosts without lifecycle and unknown statuses provide no verdict.
export function buildSshHostHealthById(
  sshTargets: readonly { id: string; connected?: boolean; connectionStatus?: string }[]
): Map<ExecutionHostId, ExecutionHostHealth> {
  const health = new Map<ExecutionHostId, ExecutionHostHealth>()
  for (const target of sshTargets) {
    const status = target.connectionStatus
    if (
      target.connected === undefined ||
      (status !== undefined && !isSshConnectionStatus(status))
    ) {
      continue
    }
    health.set(sshTargetSummaryHostId(target.id), getSshConnectionHealth(status))
  }
  return health
}

/** The word a row's host badge adds; a healthy or local host keeps the bare name. */
export function getHostHealthBadgeLabel(
  health: ExecutionHostHealth | undefined,
  t: Translate,
  vmState?: ExecutionHostVmState
): string | undefined {
  switch (health) {
    case undefined:
    case 'local':
    case 'available':
      return undefined
    case 'connecting':
      return t('runtime.health.connecting', 'Connecting')
    case 'blocked':
      return t('runtime.health.update', 'Update needed')
    case 'disconnected':
      return t('runtime.health.disconnected', 'Disconnected')
    case 'error':
      return vmState === 'resume_failed'
        ? t('runtime.health.resumeFailed', 'Resume failed')
        : vmState === 'provision_failed'
          ? t('runtime.health.setupFailed', 'Setup failed')
          : t('runtime.health.error', 'Needs attention')
    case 'provisioning':
      return t('runtime.health.provisioning', 'Provisioning')
    case 'suspended':
      // As on the desktop: without a VM, only an idle WSL host is suspended, and it sleeps.
      return vmState
        ? t('runtime.health.suspended', 'Suspended')
        : t('runtime.health.asleep', 'Asleep')
    case 'waking':
      return t('runtime.health.waking', 'Waking')
  }
}
