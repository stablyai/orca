import React, { useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { isRelayedWslMachineLive } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-statuses'
import { portForwardOwnerKey } from './port-forward-owner'

/** Why a relayed WSL host's forwards answer nothing now: its machine is offline, or the
 *  machine lists the host stopped, out of date or asleep (a forward's own connections never
 *  wake it). Display only: it sends nothing, so it never wakes the host itself. The forwards'
 *  listeners stay up and work again on their own once the host is back, so without this a
 *  connection to one just closes empty. Reads only what the window already holds. */
export function RelayedForwardsHostNote({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const target = parseRelayedWslHostEnvironmentId(environmentId)
  const hostId = toRuntimeExecutionHostId(environmentId)
  const host = useSyncExternalStore(
    subscribeRelayedWslHosts,
    () => relayedWslHostOf(hostId),
    () => relayedWslHostOf(hostId)
  )
  // With no forward listed there is nothing that answers empty, so nothing to explain.
  const hasForwards = useAppStoreKey(
    'portForwardsByConnection',
    (portForwardsByConnection) =>
      (portForwardsByConnection[portForwardOwnerKey({ kind: 'runtime', environmentId })]?.length ??
        0) > 0
  )
  const machineLive = useAppStore((state) =>
    target ? isRelayedWslMachineLive(state, target.pairedEnvironmentId) : true
  )
  const machineName = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    target
      ? (host?.pairedName ??
        runtimeEnvironments?.find((entry) => entry.id === target.pairedEnvironmentId)?.name ??
        null)
      : null
  )
  const machine =
    machineName ?? t('ports.relayedForwards.thisComputer', 'The computer this WSL host runs on')
  const message = !hasForwards
    ? null
    : !machineLive
      ? t(
          'ports.relayedForwards.machineOffline',
          '{{machine}} is offline. These forwards work again once it reconnects.',
          { machine }
        )
      : host?.stopped
        ? t(
            'ports.relayedForwards.hostStopped',
            '{{host}} is stopped. Start it on {{machine}} to use these forwards.',
            { host: host.label, machine }
          )
        : host?.needsUpdate
          ? t(
              'ports.relayedForwards.hostNeedsUpdate',
              '{{host}} needs an update on {{machine}} before these forwards work.',
              { host: host.label, machine }
            )
          : host?.idle
            ? t(
                'ports.relayedForwards.hostAsleep',
                "{{host}} is asleep. These forwards work again once it's woken: open a terminal on it to wake it.",
                { host: host.label }
              )
            : null
  return message ? (
    <div role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
      {message}
    </div>
  ) : null
}
