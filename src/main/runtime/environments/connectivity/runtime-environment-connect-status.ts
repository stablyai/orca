import type { KnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeHostStatusResponse } from '#shared/remote-runtime/host-status/runtime-host-status'
import { managedOrcadStartedSince } from '../../../managed-server/lifecycle/orcad-managed-start-tracking'
import { getRuntimeEnvironmentStatus } from '../status/runtime-environment-status-probe'

/** Connect's answer. `timeoutMs` bounds the wait for a host, not the start of its stopped server. */
export async function connectRuntimeEnvironmentStatus(
  userDataPath: string,
  environment: KnownRuntimeEnvironment,
  timeoutMs?: number
): Promise<RuntimeHostStatusResponse> {
  const askedAt = performance.now()
  const response = await getRuntimeEnvironmentStatus(userDataPath, environment.id, timeoutMs, {
    reconnect: true
  })
  if (
    response.ok ||
    response.error.code !== 'runtime_unavailable' ||
    environment.connectionDependency !== 'ssh-tunnel' ||
    !(await managedOrcadStartedSince(environment.id, askedAt))
  ) {
    return response
  }
  // The default limit: a restarted server may need its tunnel rebuilt first.
  return connectRuntimeEnvironmentStatus(userDataPath, environment)
}
