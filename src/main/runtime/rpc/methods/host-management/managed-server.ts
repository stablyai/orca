import {
  ManagedServerRecover,
  ManagedServerSelector,
  ManagedServerStatus,
  ManagedServerUpdate
} from '#shared/rpc-contract/host-management/managed-server-params'
import {
  getManagedServerActions,
  type ManagedServerActions
} from '../../../hosts/management/managed-server-actions-registry'
import { defineMethod } from '../../core'
import { readOrcadUpdateConsent } from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Only desktop main registers actions; report absence like an older host's method_not_found.
function actions(): ManagedServerActions {
  const registered = getManagedServerActions()
  if (!registered) {
    throw new Error('managed_server_unavailable')
  }
  return registered
}

export const MANAGED_SERVER_METHODS = [
  defineMethod({
    name: 'managedServer.status',
    permission: 'workspace',
    share: 'not-shared',
    // Only this desktop can update its SSH-managed servers, so it answers even a call naming one.
    // Phones gate status and update on managedServer.mobile.v1.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: ManagedServerStatus,
    handler: ({
      selector,
      skipTerminalCensus
    }): Promise<RpcResultByMethod['managedServer.status']> =>
      actions().status(selector, { terminalCensus: skipTerminalCensus !== true })
  }),
  defineMethod({
    name: 'managedServer.update',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: ManagedServerUpdate,
    handler: (
      { selector, force, endInProcessTerminals, pastLiveTerminals },
      { callerScope }
    ): Promise<RpcResultByMethod['managedServer.update']> => {
      // A phone updates only through Update anyway (pastLiveTerminals, which keeps the version and
      // incumbent checks); a bare force or the end-terminals `--yes` stays with the desktop and CLI.
      if (callerScope?.kind === 'mobile' && (force === true || endInProcessTerminals === true)) {
        throw new Error('managed_server_update_option_not_allowed')
      }
      return actions().update(
        selector,
        force === true,
        readOrcadUpdateConsent(pastLiveTerminals),
        endInProcessTerminals === true
      )
    }
  }),
  defineMethod({
    name: 'managedServer.rollback',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ManagedServerSelector,
    handler: ({ selector }): Promise<RpcResultByMethod['managedServer.rollback']> =>
      actions().rollback(selector)
  }),
  defineMethod({
    name: 'managedServer.recover',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ManagedServerRecover,
    handler: ({
      selector,
      acceptChangedState
    }): Promise<RpcResultByMethod['managedServer.recover']> =>
      actions().recover(selector, acceptChangedState === true)
  }),
  defineMethod({
    name: 'managedServer.stop',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ManagedServerSelector,
    handler: ({ selector }): Promise<RpcResultByMethod['managedServer.stop']> =>
      actions().stop(selector)
  }),
  defineMethod({
    name: 'managedServer.cancelStop',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ManagedServerSelector,
    handler: ({ selector }): Promise<RpcResultByMethod['managedServer.cancelStop']> =>
      actions().cancelStop(selector)
  }),
  // Use a separate method: older desktops would strip a flag and decommission instead.
  defineMethod({
    name: 'managedServer.forget',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ManagedServerSelector,
    handler: ({ selector }): Promise<RpcResultByMethod['managedServer.forget']> =>
      actions().forget(selector)
  })
] as const
