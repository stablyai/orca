import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { supportsWorkerLifecycleNodePtyOwner } from './daemon-worker-lifecycle-owner'

export type DaemonHelloIdentity = {
  launchNonce: string | null
  startedAtMs: number | null
  entryPath: string | null
  appVersion: string | null
  spawnerExecPath: string | null
  providerSpawn?: true
  /** Only the PTY-owning server enables this; relay-only servers must never advertise it. */
  workerLifecycle?: true
  providerRelay?: true
  providerRelayKeep?: true
  providerRelayAcks?: true
  providerRelayTypedDialogs?: true
}

/** Serialize current owner capabilities at hello, retaining the existing server feature hint. */
export function daemonHelloEndpointIdentity(
  identity: DaemonHelloIdentity & { toolRelayFront?: unknown }
): { daemonIdentity?: DaemonEndpointIdentity } {
  if (!identity.launchNonce || !identity.startedAtMs) {
    return {}
  }
  return {
    daemonIdentity: {
      ...(identity.providerSpawn ? { providerSpawn: true as const } : {}),
      ...(identity.workerLifecycle && supportsWorkerLifecycleNodePtyOwner()
        ? { workerLifecycle: true as const, workerLifecycleNodePty: true as const }
        : {}),
      ...(identity.providerRelay ? { providerRelay: true as const } : {}),
      ...(identity.providerRelayKeep ? { providerRelayKeep: true as const } : {}),
      ...(identity.providerRelayAcks ? { providerRelayAcks: true as const } : {}),
      ...(identity.providerRelayTypedDialogs ? { providerRelayTypedDialogs: true as const } : {}),
      ...(identity.toolRelayFront ? { toolRelayFront: true as const } : {}),
      pid: process.pid,
      startedAtMs: identity.startedAtMs,
      launchNonce: identity.launchNonce,
      ...(identity.entryPath ? { entryPath: identity.entryPath } : {}),
      ...(identity.appVersion ? { appVersion: identity.appVersion } : {}),
      ...(identity.spawnerExecPath ? { spawnerExecPath: identity.spawnerExecPath } : {})
    }
  }
}
