import {
  parseExecutionHostId,
  type ExecutionHostId,
  type ParsedExecutionHost
} from '../../shared/execution-host/execution-host'
import type { RuntimeListingHostScope } from '../../shared/execution-host/runtime-listing-host-scope'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { findEnvironmentByName, formatSavedEnvironmentSelector } from './host-selector-alternatives'
import { toRelayedWslHostEnvironmentId } from '../../shared/remote-runtime/relay/relayed-wsl-host-id'

// A desktop's WSL hosts are `wsl:<distro>` (wsl-orcad-environment-id.ts).
const WSL_HOST_ENVIRONMENT_ID_PREFIX = 'wsl:'

export type OmittedHostScopeSelector = {
  hostId: ExecutionHostId
  /** null means this machine has no selector for the omitted host. */
  selector: string | null
}

/** omittedHostSelectors is added locally, never sent by the runtime. */
export type ListingHostScopeWithSelectors = RuntimeListingHostScope & {
  omittedHostSelectors?: OmittedHostScopeSelector[]
}

export type WithAnnotatedHostScope<TResult> = Omit<TResult, 'hostScope'> & {
  hostScope?: ListingHostScopeWithSelectors
}

// Preserve unreachable hosts as coverage gaps; pairing proves selectability, not liveness.
export async function resolveOmittedHostScopeSelectors(
  omittedHostIds: readonly ExecutionHostId[],
  /** The paired server that answered, as the caller selected it; null for this machine. */
  answeringSelector: string | null = null
): Promise<OmittedHostScopeSelector[]> {
  const parsed = omittedHostIds.map((hostId) => ({
    hostId,
    host: parseExecutionHostId(hostId)
  }))
  const environments = parsed.some((entry) => entry.host?.kind === 'runtime')
    ? await listPairedEnvironments()
    : []
  const answering = answeringSelector
    ? findEnvironmentByName(environments, answeringSelector)
    : undefined
  return parsed.map(({ hostId, host }) => ({
    hostId,
    selector: resolveSelector(host, environments, answering?.id ?? null)
  }))
}

async function listPairedEnvironments(): Promise<{ id: string; name: string }[]> {
  const [, { getDefaultUserDataPath }, { listEnvironments }] = await Promise.all([
    import('../runtime/pairing/environments.js'),
    import('../runtime/profile/metadata.js'),
    import('../../shared/remote-runtime/host-store/runtime-environment-store.js')
  ])
  return (await listEnvironments(getDefaultUserDataPath())).map((environment) => ({
    id: environment.id,
    name: environment.name
  }))
}

function resolveSelector(
  host: ParsedExecutionHost | null,
  environments: readonly { id: string; name: string }[],
  answeringEnvironmentId: string | null
): string | null {
  if (host?.kind === 'runtime') {
    const environment = findEnvironmentByName(environments, host.environmentId)
    if (environment) {
      return formatSavedEnvironmentSelector(environment)
    }
    // The answering server's own WSL host is reached through that server, as the desktop does.
    if (answeringEnvironmentId && host.environmentId.startsWith(WSL_HOST_ENVIRONMENT_ID_PREFIX)) {
      const relayed = toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: answeringEnvironmentId,
        hostEnvironmentId: host.environmentId
      })
      return `--environment ${quoteCliCommandArgument(relayed)}`
    }
    return null
  }
  // Listings take no --host flag; local and SSH hosts are reached through the answering runtime.
  return null
}

/** An absent scope means coverage is unknown. */
export function formatListingHostScope(scope: ListingHostScopeWithSelectors | undefined): string {
  if (!scope) {
    return 'scope: unverifiable — this host does not report which hosts it lists'
  }
  const covered = scope.hostIds.length > 0 ? scope.hostIds.join(', ') : 'none'
  if (scope.omittedHostIds.length === 0) {
    return `scope: ${covered}`
  }
  const omitted = formatOmittedHosts(scope.omittedHostIds, scope.omittedHostSelectors)
  return `scope: ${covered} — not covered: ${omitted}`
}

/** Each omitted host with the flag that reaches it, comma-separated. */
export function formatOmittedHosts(
  omittedHostIds: readonly ExecutionHostId[],
  selectors: readonly OmittedHostScopeSelector[] = []
): string {
  const selectorByHostId = new Map(selectors.map((entry) => [entry.hostId, entry.selector]))
  return omittedHostIds
    .map((hostId) => {
      if (!selectorByHostId.has(hostId)) {
        return hostId
      }
      const selector = selectorByHostId.get(hostId)
      if (selector) {
        return `${hostId} (${selector})`
      }
      const kind = parseExecutionHostId(hostId)?.kind
      return kind === 'local' || kind === 'ssh'
        ? `${hostId} (reached through this runtime; no flag selects it)`
        : `${hostId} (not selectable from this machine)`
    })
    .join(', ')
}

export async function annotateOmittedHostScope(
  result: { hostScope?: ListingHostScopeWithSelectors },
  answeringSelector: string | null = null
): Promise<void> {
  const scope = result.hostScope
  if (!scope || scope.omittedHostIds.length === 0) {
    return
  }
  scope.omittedHostSelectors = await resolveOmittedHostScopeSelectors(
    scope.omittedHostIds,
    answeringSelector
  )
}
