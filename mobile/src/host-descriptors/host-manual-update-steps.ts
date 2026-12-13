import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import type { Translate } from '../i18n/mobile-i18n'
import type { HostUpdateSupport } from '../transport/connection/host-status-gates'

// Desktops update through their own app, and servers a client can update need no steps.
export function hostManualUpdateSteps(
  support: HostUpdateSupport | undefined,
  capabilities: readonly string[],
  t: Translate,
  hostName?: string
): string | null {
  if (!support || support.installMode === 'interactive') {
    return null
  }
  if (support.automatic && capabilities.includes(REMOTE_SERVER_UPDATE_CAPABILITY)) {
    return null
  }
  if (support.reason === 'manual-service-update-required') {
    return t(
      'host.edit.updateStepsServiceManager',
      'Update it with its package manager or service manager.'
    )
  }
  if (support.reason === 'unpackaged-build') {
    return t('host.edit.updateStepsSourceCheckout', 'Update it from its source checkout.')
  }
  if (support.reason === 'updates-disabled-by-policy') {
    return t('host.updates.failedPolicy', 'This update is not allowed by your update policy.')
  }
  if (support.reason === 'disabled-by-host-policy') {
    return t(
      'host.updates.failedServerPolicy',
      'This server’s administrator policy does not allow this update.'
    )
  }
  if (
    support.reason === 'pinned-update-unsupported' ||
    (support.reason === 'updater-unavailable' &&
      support.installMode === 'unsupported-headless-serve')
  ) {
    return t(
      'host.edit.updateStepsServerOld',
      'Update {{server}} once by hand to get the Update button here.',
      { server: hostName || 'this server' }
    )
  }
  return t('host.edit.updateStepsServer', 'Update Orca on the server, then restart it.')
}
