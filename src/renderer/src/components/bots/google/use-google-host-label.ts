import { useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { useAppStore } from '@/store'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'

/** Where the Google sign-ins live: this computer, or the paired server Settings points at. */
export function useGoogleHostLabel(target: RuntimeClientTarget): string {
  const t = useTranslate()
  const hostId =
    target.kind === 'environment' ? toRuntimeExecutionHostId(target.environmentId) : null
  const relayed = useSyncExternalStore(
    subscribeRelayedWslHosts,
    () => (hostId ? relayedWslHostOf(hostId) : null),
    () => (hostId ? relayedWslHostOf(hostId) : null)
  )
  const name = useAppStore((state) => {
    if (target.kind !== 'environment' || !hostId) {
      return null
    }
    if (relayed || runtimeEnvironmentById(state.runtimeEnvironments, target.environmentId)) {
      return selectExecutionHostDisplayLabel(state, hostId, { t })
    }
    return null
  })
  return target.kind === 'local'
    ? t('bots.google.thisComputer', 'this computer')
    : (name ?? t('bots.google.thisServer', 'this server'))
}
