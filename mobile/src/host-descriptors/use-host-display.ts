import {
  resolveHostDisplay,
  type HostDisplayResolution
} from '../../../src/shared/execution-host/host-display-resolution'
import {
  readHostDescriptor,
  useHostDescriptor,
  type HostMachineDescriptor
} from './host-descriptor-store'
import { classifyLegacyHostName } from '../host-catalog/host-name-identity'
import type { HostMachine } from '../../../src/shared/execution-host/host-machine-line'

export type HostDisplaySource = {
  id: string
  name: string
  personalName?: string
  lastKnownMachineName?: string
  lastKnownHostPlatform?: NodeJS.Platform
  lastKnownHostMachine?: HostMachine
}

// Live descriptors override persisted identity even when empty; the phone’s rename still wins the title.
// Pass null while loading; older shell labels retain their legacy classification.
export function useHostDisplay(host: HostDisplaySource | null): HostDisplayResolution {
  return hostDisplay(host, useHostDescriptor(host?.id))
}

export function readHostDisplay(host: HostDisplaySource): HostDisplayResolution {
  return hostDisplay(host, readHostDescriptor(host.id))
}

function hostDisplay(
  host: HostDisplaySource | null,
  live: HostMachineDescriptor | null
): HostDisplayResolution {
  return resolveHostDisplay({
    name: host ? hostDisplayName(host, live) : '',
    machineName: live ? live.machineName : (host?.lastKnownMachineName ?? null),
    platform: live ? live.platform : (host?.lastKnownHostPlatform ?? null),
    machine: live ? (live.machine ?? null) : (host?.lastKnownHostMachine ?? null)
  })
}

/** The name a host's row shows, so a search finds what is on screen. */
export function hostDisplayName(
  host: HostDisplaySource,
  live: HostMachineDescriptor | null = readHostDescriptor(host.id)
): string {
  // Why: a source without identity fields (a page handed its host by an older shell) holds a label.
  const identity = classifyLegacyHostName(host)
  return identity.personalName ?? live?.machineName ?? identity.name
}
