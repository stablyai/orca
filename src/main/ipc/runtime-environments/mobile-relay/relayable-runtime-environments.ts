import {
  listEnvironments,
  resolveEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { RuntimeEnvironmentStoreError } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import { sharedHostKey } from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { pairedTeammateViewHost } from '../../../../shared/remote-runtime/pairing/paired-teammate-views'
import { parseRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { classifyRuntimeEnvironmentHost } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import { wslHostsGateOpen } from '../../../wsl/host-lifecycle/wsl-host-gate'
import type { WslHostPhoneReach } from '../../../wsl/host-lifecycle/wsl-host-phone-reach'
import { getWslHostPhoneGate } from '../../../wsl/host-lifecycle/wsl-host-service-instance'

export type RelayableEnvironmentEntry = {
  environment: KnownRuntimeEnvironment
  reach: WslHostPhoneReach | null
}

/** Servers a phone may reach, each with its WSL host reach (null for any other server). */
export async function listRelayableEnvironments(
  userDataPath: string
): Promise<RelayableEnvironmentEntry[]> {
  // One records read per list: the phone polls it every few seconds.
  const wslReaches = wslHostsGateOpen() ? await getWslHostPhoneGate()?.reachAll() : undefined
  const relayable: RelayableEnvironmentEntry[] = []
  for (const environment of await listEnvironments(userDataPath)) {
    const reach =
      classifyRuntimeEnvironmentHost(environment).kind === 'wsl'
        ? (wslReaches?.get(environment.id) ?? 'hidden')
        : null
    if (reach !== 'hidden') {
      relayable.push({ environment, reach })
    }
  }
  return relayable
}

/** Point lookup for one relayable server, avoiding full-registry list clones per watch/resolve. */
export async function findRelayableEnvironment(
  userDataPath: string,
  environmentId: string
): Promise<RelayableEnvironmentEntry | undefined> {
  if (
    sharedHostKey(environmentId) ||
    pairedTeammateViewHost(environmentId) ||
    parseRelayedWslHostEnvironmentId(environmentId)
  ) {
    return undefined
  }
  let environment: KnownRuntimeEnvironment
  try {
    environment = await resolveEnvironment(userDataPath, environmentId)
  } catch (error) {
    if (error instanceof RuntimeEnvironmentStoreError && error.code === 'invalid_argument') {
      return undefined
    }
    throw error
  }
  // resolveEnvironment falls back to matching by name; relay requests use exact saved IDs.
  if (environment.id !== environmentId) {
    return undefined
  }
  const reach =
    classifyRuntimeEnvironmentHost(environment).kind === 'wsl'
      ? ((wslHostsGateOpen() ? await getWslHostPhoneGate()?.reach(environment.id) : undefined) ??
        'hidden')
      : null
  return reach === 'hidden' ? undefined : { environment, reach }
}
