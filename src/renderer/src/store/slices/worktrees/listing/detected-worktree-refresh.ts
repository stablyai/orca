import { getEnvironmentSshStateGeneration } from '../../ssh/runtime-environment-ssh'
import { getRuntimeEnvironmentConnectionGeneration } from '../../runtime-status/runtime-status-connection-generation'
import {
  createDetectedWorktreeRefreshLeaseRegistry,
  type DetectedWorktreeRefreshLease
} from './detected-worktree-refresh-leases'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { DetectedWorktreeListResult } from '../../../../../../shared/worktree/types'
import type {
  HostQualifiedDetectedWorktreeResult,
  ProviderRequestId,
  SshExecutionHostId
} from '../../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import type {
  DetectedWorktreeRefreshOptions,
  DetectedWorktreeRefreshOutcome
} from './worktree-slice-types'
import { teardownMissingWorktreeTerminalsBestEffort } from '../teardown/missing-worktree-terminal-teardown'
import { directSshAuthorityIsComplete } from './direct-ssh-authority'
import {
  detectedWorktreeRefreshKey,
  detectedWorktreeTarget,
  isDetectedWorktreeListResult,
  listDetectedWorktreesForRepo,
  startDetectedWorktreeProviderRequest
} from './detected-worktree-provider-request'

const runtimeDetectedWorktreeRefreshesInFlight = new Map<
  string,
  Promise<DetectedWorktreeListResult>
>()

/**
 * When each shared listing began, so a caller that joins it later still learns how old its answer
 * may be. Why: a change written after the listing began may be missing from its result.
 */
const runtimeRefreshStartedAt = new WeakMap<Promise<DetectedWorktreeListResult>, number>()
const providerRequestStartedAt = new Map<ProviderRequestId, number>()
const PROVIDER_REQUEST_STARTS_KEPT = 64

const STALE_RUNTIME_GENERATION_ERROR = 'runtime_environment_generation_changed'
// Retry one stale generation; a second signals ongoing churn and must fail visibly instead of stalling.
const STALE_RUNTIME_GENERATION_RETRIES = 1

export function isStaleRuntimeGenerationError(error: unknown): boolean {
  return error instanceof Error && error.message === STALE_RUNTIME_GENERATION_ERROR
}

export const detectedWorktreeRefreshLeaseRegistry = createDetectedWorktreeRefreshLeaseRegistry({
  startProviderRequest: startDetectedWorktreeProviderRequest,
  cancelProviderRequest: async (request) => {
    await window.api.worktrees.cancelListDetected?.({
      providerRequestId: request.providerRequestId
    })
  }
})

export function acquireDetectedWorktreeRefreshLeaseForRepo(
  repoId: string,
  options: DetectedWorktreeRefreshOptions
): DetectedWorktreeRefreshLease {
  const parsedHost = parseExecutionHostId(options.executionHostId)
  if (!parsedHost || parsedHost.kind === 'runtime') {
    throw new Error('Provider leases require a local or direct SSH execution host')
  }
  const publicKey = detectedWorktreeRefreshKey(repoId, options)
  if (parsedHost.kind === 'local') {
    return detectedWorktreeRefreshLeaseRegistry.acquire(
      publicKey,
      { repoId, executionHostId: LOCAL_EXECUTION_HOST_ID },
      options.forceFresh
    )
  }
  if (
    !options.directSshAuthority ||
    !directSshAuthorityIsComplete(options.directSshAuthority, parsedHost.targetId)
  ) {
    throw new Error('Direct SSH provider leases require exact target authority')
  }
  return detectedWorktreeRefreshLeaseRegistry.acquire(
    publicKey,
    {
      repoId,
      executionHostId: options.executionHostId as SshExecutionHostId,
      expectedAuthority: { ...options.directSshAuthority }
    },
    options.forceFresh
  )
}

export function qualifiedProviderResultIsAdmitted(
  result: HostQualifiedDetectedWorktreeResult,
  providerRequestId: ProviderRequestId,
  repoId: string,
  options: DetectedWorktreeRefreshOptions
): result is Extract<
  HostQualifiedDetectedWorktreeResult,
  { status: 'complete' | 'non-authoritative' }
> {
  if (
    result.providerRequestId !== providerRequestId ||
    (result.status !== 'complete' && result.status !== 'non-authoritative') ||
    !isDetectedWorktreeListResult(result.result) ||
    !result.authority ||
    result.repoId !== repoId ||
    result.result.repoId !== repoId ||
    result.result.authoritative !== (result.status === 'complete')
  ) {
    return false
  }
  const parsedHost = parseExecutionHostId(options.executionHostId)
  if (parsedHost?.kind === 'local') {
    return (
      result.authority.kind === 'local' &&
      result.authority.executionHostId === LOCAL_EXECUTION_HOST_ID
    )
  }
  const expected = options.directSshAuthority
  return (
    parsedHost?.kind === 'ssh' &&
    expected !== undefined &&
    result.authority.kind === 'direct-ssh' &&
    result.authority.executionHostId === options.executionHostId &&
    result.authority.targetId === expected.targetId &&
    result.authority.providerEpoch === expected.providerEpoch &&
    result.authority.connectionGeneration === expected.connectionGeneration
  )
}

export function normalizeNotAdmittedProviderResult(
  result: HostQualifiedDetectedWorktreeResult,
  providerRequestId: ProviderRequestId,
  executionHostId: ExecutionHostId
): HostQualifiedDetectedWorktreeResult {
  if (
    result.providerRequestId === providerRequestId &&
    result.status !== 'complete' &&
    result.status !== 'non-authoritative' &&
    'executionHostId' in result &&
    result.executionHostId === executionHostId
  ) {
    return result
  }
  return {
    providerRequestId,
    executionHostId,
    status: 'rejected'
  }
}

async function listDetectedWorktreesForRuntimeRepoOnce(
  repoId: string,
  options: DetectedWorktreeRefreshOptions,
  environmentId: string
): Promise<DetectedWorktreeRefreshOutcome> {
  // Recompute generation-keyed coalescing key on retry so reconnect cannot join superseded scans.
  const key = detectedWorktreeRefreshKey(repoId, options)
  const connectionGeneration = getEnvironmentSshStateGeneration(environmentId)
  const runtimeConnectionGeneration = getRuntimeEnvironmentConnectionGeneration(environmentId)
  let refresh = options.forceFresh ? undefined : runtimeDetectedWorktreeRefreshesInFlight.get(key)
  if (!refresh) {
    refresh = listDetectedWorktreesForRepo({ kind: 'environment', environmentId }, repoId, {
      reuseRecentCompatibilityFailure: options.reuseRecentCompatibilityFailure
    })
    runtimeDetectedWorktreeRefreshesInFlight.set(key, refresh)
    runtimeRefreshStartedAt.set(refresh, performance.now())
  }
  const listingStartedAt = runtimeRefreshStartedAt.get(refresh)
  try {
    const result = await refresh
    if (
      getEnvironmentSshStateGeneration(environmentId) !== connectionGeneration ||
      getRuntimeEnvironmentConnectionGeneration(environmentId) !== runtimeConnectionGeneration
    ) {
      throw new Error(STALE_RUNTIME_GENERATION_ERROR)
    }
    // Each joined caller needs teardown for its own known IDs (#10562); stale catalog publications may neither merge nor stop terminals.
    if (!options.isStaleCatalogPublication?.(result)) {
      await teardownMissingWorktreeTerminalsBestEffort(
        { kind: 'environment', environmentId },
        repoId,
        options.connectionId,
        options.knownWorktreeIds,
        result
      )
    }
    return {
      status: 'admitted',
      result,
      repoKind: result.repoKind ?? options.repoKind,
      executionHostId: options.executionHostId,
      ...(listingStartedAt !== undefined ? { listingStartedAt } : {}),
      runtimeAuthority: {
        environmentId,
        connectionGeneration,
        runtimeConnectionGeneration
      }
    }
  } finally {
    if (runtimeDetectedWorktreeRefreshesInFlight.get(key) === refresh) {
      runtimeDetectedWorktreeRefreshesInFlight.delete(key)
    }
  }
}

export async function listDetectedWorktreesForRepoCoalesced(
  repoId: string,
  options: DetectedWorktreeRefreshOptions
): Promise<DetectedWorktreeRefreshOutcome> {
  const target = detectedWorktreeTarget(options.executionHostId)
  if (target.kind === 'environment') {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await listDetectedWorktreesForRuntimeRepoOnce(repoId, options, target.environmentId)
      } catch (err) {
        // Retry fenced replies: they prove old connection, not empty repo; throwing immediately strands missing sidebar rows (#19241).
        if (attempt >= STALE_RUNTIME_GENERATION_RETRIES || !isStaleRuntimeGenerationError(err)) {
          throw err
        }
      }
    }
  }

  const lease = acquireDetectedWorktreeRefreshLeaseForRepo(repoId, options)
  // Leases that join one provider request share its id; the first one records when it began.
  const listingStartedAt =
    providerRequestStartedAt.get(lease.providerRequestId) ?? performance.now()
  if (!providerRequestStartedAt.has(lease.providerRequestId)) {
    providerRequestStartedAt.set(lease.providerRequestId, listingStartedAt)
    // Why not forget on settle: a waiter that cancels early settles before the request does.
    // Request ids only grow, so the oldest entry is the one no new lease can join.
    if (providerRequestStartedAt.size > PROVIDER_REQUEST_STARTS_KEPT) {
      const oldest = providerRequestStartedAt.keys().next().value
      if (oldest !== undefined) {
        providerRequestStartedAt.delete(oldest)
      }
    }
  }
  let providerResult: HostQualifiedDetectedWorktreeResult
  try {
    providerResult = await lease.result
  } catch {
    return {
      status: 'not-admitted',
      providerResult: {
        providerRequestId: lease.providerRequestId,
        executionHostId: options.executionHostId,
        status: 'rejected'
      },
      executionHostId: options.executionHostId,
      directSshAuthority: options.directSshAuthority
    }
  }
  if (
    !qualifiedProviderResultIsAdmitted(providerResult, lease.providerRequestId, repoId, options)
  ) {
    return {
      status: 'not-admitted',
      providerResult: normalizeNotAdmittedProviderResult(
        providerResult,
        lease.providerRequestId,
        options.executionHostId
      ),
      executionHostId: options.executionHostId,
      directSshAuthority: options.directSshAuthority
    }
  }
  if (!options.isStaleCatalogPublication?.(providerResult.result)) {
    await teardownMissingWorktreeTerminalsBestEffort(
      target,
      repoId,
      options.connectionId,
      options.knownWorktreeIds,
      providerResult.result
    )
  }
  return {
    status: 'admitted',
    result: providerResult.result,
    repoKind: providerResult.result.repoKind ?? options.repoKind,
    providerResult,
    executionHostId: options.executionHostId,
    directSshAuthority: options.directSshAuthority,
    listingStartedAt
  }
}
