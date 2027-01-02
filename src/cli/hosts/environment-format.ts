import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { EnvironmentAddResult } from '../runtime/pairing/environments'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { formatSavedEnvironmentSelector } from './host-selector-alternatives'

export function formatEnvironmentAdd({
  environment,
  updatedExisting,
  unconfirmed
}: EnvironmentAddResult): string {
  if (updatedExisting) {
    return `This server is already paired as "${environment.name}"; updated its connection.`
  }
  const saved = `Saved environment ${environment.name} (${environment.id})`
  return unconfirmed
    ? `${saved}, but Orca couldn't confirm the pairing code with that server. Once the server is reachable, check it with \`${resolveInvokedCliCommand()} status ${formatSavedEnvironmentSelector(environment)}\`.`
    : `${saved}.`
}

export function formatEnvironmentList(result: {
  environments: PublicKnownRuntimeEnvironment[]
}): string {
  if (result.environments.length === 0) {
    return 'No saved environments.'
  }
  return result.environments
    .map(
      (environment) =>
        `${environment.id}  ${environment.name}  ${environment.endpoints[0]?.endpoint ?? 'no-endpoint'}`
    )
    .join('\n')
}

export function formatEnvironment(environment: PublicKnownRuntimeEnvironment): string {
  return [
    `id: ${environment.id}`,
    `name: ${environment.name}`,
    `runtimeId: ${environment.runtimeId ?? 'unknown'}`,
    `lastUsedAt: ${environment.lastUsedAt === null ? 'never' : (new Date(environment.lastUsedAt).toJSON() ?? environment.lastUsedAt)}`,
    `preferredEndpointId: ${environment.preferredEndpointId}`,
    ...environment.endpoints.map(
      (endpoint) => `endpoint: ${endpoint.id} ${endpoint.kind} ${endpoint.endpoint}`
    )
  ].join('\n')
}
