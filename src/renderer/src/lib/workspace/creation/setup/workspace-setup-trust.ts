import {
  projectGroupHookOwner,
  projectGroupHookTrustKey
} from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { approvedOrcaHookContentHashes } from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { AppState } from '@/store/types'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { SetupDecision } from '#shared/worktree/create-types'
import type { CheckedSetupApproval } from '#shared/worktree/creation/approved-setup-hashes'
import { ensureHooksApproved } from '../../../../runtime/repo-hooks/ensure-hooks-confirmed'
import { findHookRepo } from '../../../../runtime/repo-hooks/hook-owner-resolution'
import { settleComposerSubmit } from '../composer-submit-cancellation'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { SetupHooksCreateSource } from '#shared/worktree/setup-hooks-create-source'

export async function confirmWorkspaceSetupDecision<T extends SetupDecision | undefined>(
  stateOrGetter: AppState | (() => AppState),
  repoId: string,
  decision: T,
  ownerHostId: ExecutionHostId | undefined,
  isCancelled: () => boolean,
  signal?: AbortSignal,
  createSource?: SetupHooksCreateSource,
  context: 'workspace' | 'vm' = 'workspace',
  preinspectedHooks?: OrcaHooks | null
): Promise<
  | ({ setupDecision: T | 'skip' | 'run'; trustDecision?: 'run' | 'skip' } & CheckedSetupApproval)
  | 'cancelled'
> {
  if (decision === 'skip') {
    return isCancelled() || signal?.aborted ? 'cancelled' : { setupDecision: decision }
  }
  const trust = await settleComposerSubmit(
    ensureHooksApproved(
      stateOrGetter,
      repoId,
      'setup',
      ownerHostId,
      undefined,
      isCancelled,
      signal,
      createSource,
      context,
      undefined,
      preinspectedHooks
    ),
    isCancelled
  )
  if (trust.status === 'cancelled' || signal?.aborted || trust.value.skipReason === 'cancelled') {
    return 'cancelled'
  }
  const { decision: trustDecision, approvedContentHash, approvedContentHashes } = trust.value
  const state = typeof stateOrGetter === 'function' ? stateOrGetter() : stateOrGetter
  const perVersion =
    context === 'workspace' &&
    state.repos.some(
      (repo) =>
        repo.id === repoId &&
        getRepoExecutionHostId(repo) === (ownerHostId ?? 'local') &&
        repo.hookSettings?.setupTrustPolicy === 'per-version'
    )
  // Saved grants stay revocable on paired hosts too. Only a fresh choice pins the inspected version.
  if (perVersion && trust.value.projectSetupApproved && trustDecision === 'run') {
    return { setupDecision: decision }
  }
  if (
    (trust.value.projectSetupApproved || trust.value.skipReason === 'inspection-failed') &&
    context === 'workspace' &&
    !isWebClientLocation() &&
    (!ownerHostId || ownerHostId === 'local') &&
    state.repos.some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === 'local') &&
    (trust.value.projectSetupApproved ||
      approvedOrcaHookContentHashes(state.trustedOrcaHooks, repoId, 'setup').length > 0)
  ) {
    // Send no approval. The bundled host checks committed trust against the created workspace.
    const hashes = approvedOrcaHookContentHashes(state.trustedOrcaHooks, repoId, 'setup')
    // Leave issue commands to their own inspection and consent check.
    return { setupDecision: hashes.length ? decision : 'skip' }
  }
  const setupWasDue =
    decision === 'run' ||
    findHookRepo(state, repoId, ownerHostId)?.hookSettings?.setupRunPolicy !== 'skip-by-default'
  if (
    trustDecision !== 'run' ||
    (approvedContentHash === undefined && !approvedContentHashes?.length)
  ) {
    return {
      setupDecision:
        trustDecision === 'skip'
          ? 'skip'
          : explicitFolderRunUnderRepoTrust(state, repoId, ownerHostId, decision),
      trustDecision,
      ...(trust.value.skipReason === 'inspection-failed' && setupWasDue
        ? { setupNotChecked: true as const }
        : {})
    }
  }
  // The host runs shared setup only if the created branch's content hashes to one of these.
  const approvedSetupHashes = (perVersion ? [] : (approvedContentHashes ?? [])).filter(
    (hash) => hash !== approvedContentHash
  )
  return {
    setupDecision: decision,
    trustDecision,
    ...(approvedContentHash !== undefined ? { approvedSetupHash: approvedContentHash } : {}),
    ...(approvedSetupHashes.length > 0 ? { approvedSetupHashes } : {}),
    // The run stays approved: with "run both", the script from Settings still runs.
    ...(trust.value.unreadable && setupWasDue ? { setupNotChecked: 'unreadable' as const } : {})
  }
}

/**
 * Whole-project trust carries no content hash, and a folder host skips unhashed shared setup as an
 * older client's. Say "run" outright where the project's policy would run it anyway.
 */
function explicitFolderRunUnderRepoTrust<T extends SetupDecision | undefined>(
  state: AppState,
  repoId: string,
  ownerHostId: ExecutionHostId | undefined,
  decision: T
): T | 'run' {
  if (decision !== undefined && decision !== 'inherit') {
    return decision
  }
  const group = state.projectGroups.find(
    (entry) =>
      projectGroupHookTrustKey(entry) === repoId &&
      (!ownerHostId || getRepoExecutionHostId(entry) === ownerHostId)
  )
  const repo =
    (group ? projectGroupHookOwner(group) : null) ??
    state.repos.find(
      (candidate) =>
        candidate.id === repoId &&
        (!ownerHostId || getRepoExecutionHostId(candidate) === ownerHostId)
    )
  return repo &&
    isFolderRepo(repo) &&
    (repo.hookSettings?.setupRunPolicy ?? 'run-by-default') === 'run-by-default'
    ? 'run'
    : decision
}
