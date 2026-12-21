import { createItsaplanClientForTarget } from '@/runtime/itsaplan/runtime-itsaplan-client'
import {
  itsaplanConnectForTarget,
  itsaplanDisconnectForTarget,
  itsaplanStatusForTarget,
  itsaplanTestConnectionForTarget,
  type ItsaplanConnectArgs,
  type ItsaplanConnectResult
} from '@/runtime/itsaplan/runtime-itsaplan-host-client'
import {
  itsaplanRequestFailure,
  type ItsaplanConnectionStatus
} from '../../../../../shared/itsaplan/itsaplan-types'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import type { ItsaplanConnectDialogHost } from '../../itsaplan-connect-dialog'
import type { IntegrationCardConnection } from './integration-card-connection'
import { toPickedCardConnection } from './task-tracker-host-adapters'
import {
  useHostIntegrationConnection,
  type HostIntegrationAdapter
} from './use-host-integration-connection'

export type ItsaplanCardConnection = IntegrationCardConnection<
  ItsaplanConnectionStatus,
  undefined,
  undefined,
  ItsaplanConnectDialogHost
>

const NOT_CONNECTED: ItsaplanConnectionStatus = { connected: false, viewer: null, instance: null }

const ITSAPLAN_ADAPTER: HostIntegrationAdapter<
  ItsaplanConnectionStatus,
  ItsaplanConnectArgs,
  ItsaplanConnectResult,
  undefined,
  undefined
> = {
  integration: 'itsaplan',
  notConnected: NOT_CONNECTED,
  readStatus: itsaplanStatusForTarget,
  connect: itsaplanConnectForTarget,
  test: itsaplanTestConnectionForTarget,
  disconnect: itsaplanDisconnectForTarget,
  afterConnect: (_, status) => status,
  // connect returns only a viewer; re-read the host for its instance and key protection.
  rereadAfterConnect: (result) => result.ok,
  afterTest: (_, _arg, status) => status,
  afterDisconnect: () => NOT_CONNECTED,
  failedResult: itsaplanRequestFailure,
  updateHostToChange: (t, host) =>
    t(
      'components.integrations.itsaplan.updateHostToChange',
      "Update Orca on {{host}} to change its It's a Plan access from here.",
      { host }
    ),
  hostUnreachable: (t, host) =>
    t('components.integrations.hostUnreachable', "Couldn't reach {{host}}.", { host })
}

/** It's a Plan access on the host the Settings picker names. */
export function usePickedHostItsaplanConnection(
  hostScope: SettingsHostScope
): ItsaplanCardConnection {
  const host = useHostIntegrationConnection(hostScope, ITSAPLAN_ADAPTER)
  return toPickedCardConnection(hostScope, host, {
    label: host.hostLabel,
    remote: host.remote,
    connect: host.connect,
    // API URL detection runs from the host that will call It's a Plan, not from this computer.
    detectApiUrl: (appUrl) =>
      createItsaplanClientForTarget(hostScope.target).detectApiUrl({ appUrl })
  })
}
