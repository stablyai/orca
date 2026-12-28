import type { SshConnectionStatus } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import type {
  AutomationAuthorityHealth,
  AutomationExecutionHealth,
  AutomationHostCatalogState
} from './automation-host-catalog-types'

function executionHealthForStatus(status: SshConnectionStatus): AutomationExecutionHealth {
  switch (status) {
    case 'connected':
      return 'connected'
    case 'connecting':
    case 'reconnecting':
    case 'deploying-relay':
      return 'connecting'
    case 'disconnected':
    case 'auth-failed':
    case 'reconnection-failed':
    case 'error':
      return 'disconnected'
  }
}

/** Use unknown/unavailable for unhydrated/removed registrations instead of borrowing stale connection status. */
export function resolveSshExecutionHealth(
  catalogState: AutomationHostCatalogState,
  status: SshConnectionStatus | undefined,
  missingStatus: SshConnectionStatus | undefined
): AutomationExecutionHealth {
  if (catalogState === 'removed') {
    return 'unavailable'
  }
  if (catalogState === 'unhydrated') {
    return 'unknown'
  }
  const effective = status ?? missingStatus
  return effective ? executionHealthForStatus(effective) : 'unknown'
}

/** Offline Self remains reconnectable/disconnected; unavailable is reserved for removed hosts. */
export function resolveSelfExecutionHealth(
  authorityHealth: AutomationAuthorityHealth
): AutomationExecutionHealth {
  return authorityHealth === 'unavailable' ? 'disconnected' : 'connected'
}
