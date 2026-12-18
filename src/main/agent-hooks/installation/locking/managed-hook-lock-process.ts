import { randomUUID } from 'node:crypto'
import {
  managedHookProcessChanged,
  readManagedHookProcessIdentity,
  sameLinuxPidNamespace
} from './managed-hook-owner-identity'

// PIDs and even start ticks can coincide in separate containers. Only this runtime's
// token registry can prove a failed release is ours when /proc is restricted.
const runtimeId = randomUUID()

export type ManagedHookLockProcess = {
  pid: number
  hostIdentity: string
  processIdentity: string
  runtimeId?: string
}

export function lockProcess(hostIdentity: string, processIdentity: string): ManagedHookLockProcess {
  return { pid: process.pid, hostIdentity, processIdentity, runtimeId }
}

/** Callers first check the host. No local PID probe (including ESRCH) is evidence across namespaces. */
export async function inspectLockProcess(
  record: ManagedHookLockProcess,
  localIdentity: string,
  recovery?: { tokenActive: boolean; canReclaim?: () => Promise<boolean> }
): Promise<'active' | 'abandoned' | 'unverifiable'> {
  if (record.pid === process.pid && record.runtimeId === runtimeId) {
    // Cleanup has no token registry and must leave in-flight publications alone.
    return recovery?.tokenActive === false ? 'abandoned' : 'active'
  }
  if (recovery?.tokenActive) {
    return 'active'
  }
  const linux = process.platform === 'linux'
  if (linux && !sameLinuxPidNamespace(record.processIdentity, localIdentity)) {
    return 'unverifiable'
  }
  if (recovery?.canReclaim) {
    return (await recovery.canReclaim()) ? 'abandoned' : 'active'
  }
  const current = await readManagedHookProcessIdentity(record.pid)
  if (
    current === undefined ||
    (linux && current !== null && !sameLinuxPidNamespace(current, localIdentity))
  ) {
    return 'unverifiable'
  }
  return managedHookProcessChanged(record.processIdentity, current) ? 'abandoned' : 'active'
}
