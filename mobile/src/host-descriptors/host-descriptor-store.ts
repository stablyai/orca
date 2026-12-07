import { useCallback, useSyncExternalStore } from 'react'
import {
  sameHostMachine,
  type HostMachine
} from '../../../src/shared/execution-host/host-machine-line'

export type HostMachineDescriptor = {
  machineName: string | null
  platform: NodeJS.Platform | null
  /** Absent reads as null: the desktop predates machine info. */
  machine?: HostMachine | null
  runtimeId?: string | null
  installationId?: string | null
}

// Live descriptor state complements stored lastKnown fields; host-descriptor-recorder writes both.
const descriptorByHostId = new Map<string, HostMachineDescriptor>()
const listenersByHostId = new Map<string, Set<() => void>>()

// Record omissions too so readable status replies can clear stale fields; undefined identity preserves stored IDs.
export function recordHostDescriptor(hostId: string, descriptor: HostMachineDescriptor): void {
  const previous = descriptorByHostId.get(hostId)
  const runtimeId =
    descriptor.runtimeId !== undefined ? descriptor.runtimeId : previous?.runtimeId
  const installationId =
    descriptor.installationId !== undefined ? descriptor.installationId : previous?.installationId
  const nextDescriptor: HostMachineDescriptor = {
    ...descriptor,
    ...(runtimeId !== undefined ? { runtimeId } : {}),
    ...(installationId !== undefined ? { installationId } : {})
  }
  if (
    previous?.machineName === nextDescriptor.machineName &&
    previous.platform === nextDescriptor.platform &&
    sameHostMachine(previous.machine ?? null, nextDescriptor.machine ?? null) &&
    (previous.runtimeId ?? null) === (nextDescriptor.runtimeId ?? null) &&
    (previous.installationId ?? null) === (nextDescriptor.installationId ?? null)
  ) {
    return
  }
  descriptorByHostId.set(hostId, nextDescriptor)
  for (const listener of listenersByHostId.get(hostId) ?? []) {
    listener()
  }
}

export function readHostDescriptor(hostId: string): HostMachineDescriptor | null {
  return descriptorByHostId.get(hostId) ?? null
}

/** Drops a removed host's entry so a later re-pair cannot inherit the dead pairing's descriptor. */
export function forgetHostDescriptor(hostId: string): void {
  if (!descriptorByHostId.delete(hostId)) {
    return
  }
  for (const listener of listenersByHostId.get(hostId) ?? []) {
    listener()
  }
}

function subscribe(hostId: string, listener: () => void): () => void {
  const listeners = listenersByHostId.get(hostId) ?? new Set<() => void>()
  listeners.add(listener)
  listenersByHostId.set(hostId, listeners)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      listenersByHostId.delete(hostId)
    }
  }
}

export function useHostDescriptor(hostId: string | undefined): HostMachineDescriptor | null {
  const read = useCallback(
    () => (hostId ? (descriptorByHostId.get(hostId) ?? null) : null),
    [hostId]
  )
  const subscribeToHost = useCallback(
    (listener: () => void) => (hostId ? subscribe(hostId, listener) : () => {}),
    [hostId]
  )
  return useSyncExternalStore(subscribeToHost, read, read)
}
