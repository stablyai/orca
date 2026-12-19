import type { ExecutionHostRegistryEntry } from '../../../../../shared/execution-host/execution-host-registry-entry'
import {
  PROJECT_HOST_SETUP_RUNTIME_CAPABILITY,
  PROJECT_FOLDER_LINK_RUNTIME_CAPABILITY,
  WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type {
  ExecutionHostHealth,
  ExecutionHostVmState
} from '../../../../../shared/execution-host/execution-host-health'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** Why a host cannot take a project setup right now, from its health; null when health allows it. */
export function getHostHealthUnavailableDetail(
  health: ExecutionHostHealth,
  vmState?: ExecutionHostVmState,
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
      // Without a VM, only a WSL host its paired machine stopped idle is suspended.
      return vmState
        ? t(
            'auto.components.settings.RepositoryPane.hostHealth.suspended',
            'Resume this VM to set up projects'
          )
        : t(
            'auto.components.settings.RepositoryPane.hostHealth.asleepWsl',
            'This WSL host is asleep. Wake it to set up projects.'
          )
    case 'waking':
      return t('auto.components.settings.RepositoryPane.hostHealth.waking', 'VM is waking')
    case 'available':
    case 'blocked':
    case 'local':
      return null
  }
}

export function getHostSetupUnavailableDetail(
  host: ExecutionHostRegistryEntry,
  folderLink: boolean,
  t: Translate = translate
): string | null {
  if (host.health === 'blocked') {
    return t(
      'auto.components.settings.RepositoryPane.hostSetupBlockedVersion',
      'Quibo server version is incompatible'
    )
  }
  if (host.kind !== 'runtime') {
    return null
  }
  if (!host.capabilities) {
    return t(
      'auto.components.settings.RepositoryPane.hostSetupCheckingCapability',
      'Checking host capabilities'
    )
  }
  if (
    !host.capabilities.includes(PROJECT_HOST_SETUP_RUNTIME_CAPABILITY) ||
    !host.capabilities.includes(WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY) ||
    (folderLink && !host.capabilities.includes(PROJECT_FOLDER_LINK_RUNTIME_CAPABILITY))
  ) {
    return t(
      'auto.components.settings.RepositoryPane.hostSetupMissingCapability',
      'Update Quibo on this host to set up projects'
    )
  }
  return null
}
