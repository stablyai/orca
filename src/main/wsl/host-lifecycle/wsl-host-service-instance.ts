import type { WslHostService } from './wsl-host-service'
import type { WslHostPhoneGate } from './wsl-host-phone-reach'
import { createListenerSet } from '#shared/collections/listener-set'

let instance: WslHostService | null = null

/** Null where WSL hosts cannot exist (not Windows, no e2e fake). */
export function getWslHostService(): WslHostService | null {
  return instance
}

// Without the automatic watcher a ready host may have unobserved agents on shared drives.
export function includeUnwatchedWslHost(
  active: (string | undefined)[],
  auto: boolean
): (string | undefined)[] {
  if (
    process.platform === 'win32' &&
    !auto &&
    getWslHostService()
      ?.getStatuses()
      .some((host) => host.state === 'ready')
  ) {
    active.push(undefined)
  }
  return active
}

const statusListeners = createListenerSet()
let stopForwardingStatuses: (() => void) | null = null
const serviceListeners = new Set<(service: WslHostService) => void>()

export function setWslHostService(service: WslHostService | null): void {
  stopForwardingStatuses?.()
  instance = service
  stopForwardingStatuses =
    service?.onStatusesChanged(() => {
      statusListeners.notify()
    }) ?? null
  if (service) {
    for (const listener of serviceListeners) {
      listener(service)
    }
  }
}

/** Once, with the installed service or the next one: startup installs it after its consumers register. */
export function whenWslHostServiceSet(listener: (service: WslHostService) => void): () => void {
  if (instance) {
    listener(instance)
    return () => {}
  }
  const once = (service: WslHostService): void => {
    serviceListeners.delete(once)
    listener(service)
  }
  serviceListeners.add(once)
  return () => serviceListeners.delete(once)
}

/** Statuses of whichever service is installed, now or later. */
export const onWslHostStatusesChanged = statusListeners.subscribe

let phoneGate: WslHostPhoneGate | null = null

/** Null wherever the service is. */
export function getWslHostPhoneGate(): WslHostPhoneGate | null {
  return phoneGate
}

export function setWslHostPhoneGate(gate: WslHostPhoneGate | null): void {
  phoneGate = gate
}
