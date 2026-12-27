import { advanceRuntimeEnvironmentCapabilityIncarnation } from './runtime-environment-capability-evidence'
import {
  closeRemoteRuntimeRequestConnection,
  listRuntimeEnvironmentStatusOwnerIds
} from './runtime-environment-request-connections'
import {
  requestConnections,
  sharedControlConnections
} from './runtime-environment-connection-caches'
import { advanceRuntimeEnvironmentTransportGeneration } from './runtime-environment-transport-generation'

/** Servers this process holds a socket or status owner for, each able to redial on its own. */
export function listRuntimeEnvironmentTransportIds(): Set<string> {
  return new Set([
    ...requestConnections.keys(),
    ...sharedControlConnections.keys(),
    ...listRuntimeEnvironmentStatusOwnerIds()
  ])
}

/** Headless counterpart of Settings' Remove for transports: closes every socket held for this
 *  server and fences out the answers of dials still in flight. Every step runs even if an earlier
 *  one throws; the first failure is rethrown so the caller retries while the server is still held. */
export function retireRemoteRuntimeTransports(environmentId: string): void {
  let failure: { error: unknown } | undefined
  for (const step of [
    advanceRuntimeEnvironmentCapabilityIncarnation,
    advanceRuntimeEnvironmentTransportGeneration,
    closeRemoteRuntimeRequestConnection
  ]) {
    try {
      step(environmentId)
    } catch (error) {
      failure ??= { error }
    }
  }
  if (failure) {
    throw failure.error
  }
}
