import type { ExecutionHostHealth } from '../../../../../shared/execution-host/execution-host-health'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** Why a host cannot take a project setup right now, from its health; null when health allows it. */
export function getHostHealthUnavailableDetail(
  health: ExecutionHostHealth,
  t: Translate = translate
): string | null {
  switch (health) {
    case 'connecting':
      return t(
        'auto.components.settings.RepositoryPane.hostHealth.connecting',
        'Connecting to host'
      )
    case 'disconnected':
      return t(
        'auto.components.settings.RepositoryPane.hostHealth.disconnected',
        'Connect this host to set up projects'
      )
    case 'error':
      return t(
        'auto.components.settings.RepositoryPane.hostHealth.error',
        'Host connection needs attention'
      )
    case 'provisioning':
      return t(
        'auto.components.settings.RepositoryPane.hostHealth.provisioning',
        'VM is still provisioning'
      )
    case 'suspended':
      return t(
        'auto.components.settings.RepositoryPane.hostHealth.suspended',
        'Resume this VM to set up projects'
      )
    case 'waking':
      return t('auto.components.settings.RepositoryPane.hostHealth.waking', 'VM is waking')
    case 'available':
    case 'blocked':
    case 'local':
      return null
  }
}
