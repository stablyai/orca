import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { getLocalPtyProvider } from '../../pty/provider/registry'
import { clearProviderPtyState } from '../../pty/provider/state-cleanup'
import { killAllProcessesForWorktree } from '../../../runtime/workspaces/removal/lazy-worktree-teardown'
import type { Store } from '../../../persistence/loading-store/store'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

import type { Repo } from '../../../../shared/repository/repo-types'
import { hasWorktreeRemovalRepoOwnerOnOtherHost } from '../../../workspaces/removal/worktree-removal-repo-owner'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { removeWorktreeMetaRow } from '../../../persistence/host-qualified-worktree-meta'
import { pruneWorktreePRRefreshAliases } from '../../../github/pull-requests/refresh/pr-refresh-coordinator'
import { dropOrcaCreatedAgentTrustForRemovedWorktree } from '../../../runtime/workspaces/removal/worktree-removal-agent-trust-cleanup'
import {
  dropRemovedWorktreeProcessState,
  pruneRemovedWorktreeSnapshots
} from '../../../workspaces/removal/worktree-removal-process-cleanup'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import { assertNoWorktreeResidentProcesses } from '../../../workspaces/removal/worktree-resident-processes'
import { storedRemovedCheckoutPaths } from '../../../runtime/workspaces/task-folder/removed-checkout-paths'
import { assertStoredWorktreeCompanionsClean } from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'

type WorkspaceProcessesArgs = Pick<
  RemoveWorktreeArgs,
  'worktreeId' | 'checkWorkspaceProcesses' | 'stopWorkspaceProcesses'
>

/** Refuses over processes outside Orca in the checkout or in a Git companion its removal also deletes. */
export function assertNoProcessesInRemovedCheckouts(
  store: Store,
  args: WorkspaceProcessesArgs,
  worktreePath: string,
  hostId: ExecutionHostId
): Promise<void> {
  const paths = storedRemovedCheckoutPaths(store, args.worktreeId, worktreePath, hostId)
  return assertNoWorktreeResidentProcesses(paths, args, 'local')
}

/** Dirty Git companions refuse unless forced; processes outside Orca in any removed checkout refuse either way. */
export async function assertLocalCheckoutsRemovable(
  store: Store,
  args: WorkspaceProcessesArgs & Pick<RemoveWorktreeArgs, 'force'>,
  worktreePath: string,
  hostId: ExecutionHostId
): Promise<void> {
  await assertStoredWorktreeCompanionsClean(
    store,
    args.worktreeId,
    worktreePath,
    args.force,
    hostId
  )
  await assertNoProcessesInRemovedCheckouts(store, args, worktreePath, hostId)
}

/** Refuses over processes outside Orca first, so a refused delete keeps its terminals; then PTYs release handles. */
export async function stopProcessesForLocalRemoval(
  context: { runtime: OrcaRuntimeService; store: Store },
  args: WorkspaceProcessesArgs & Pick<RemoveWorktreeArgs, 'allowUnverifiedPtyStop'>,
  worktreePath: string,
  hostId: ExecutionHostId
): Promise<void> {
  await assertNoProcessesInRemovedCheckouts(context.store, args, worktreePath, hostId)
  await withWorktreeRemoveStageSpan('pty_sweep', 'local', () =>
    stopPtysForDestructiveWorktreeRemoval(context.runtime, args.worktreeId, {
      allowUnverifiedStop: args.allowUnverifiedPtyStop
    })
  )
}

export async function stopPtysForDestructiveWorktreeRemoval(
  runtime: OrcaRuntimeService,
  worktreeId: string,
  options: { connectionId?: string; allowUnverifiedStop?: boolean } = {}
): Promise<void> {
  const { connectionId, allowUnverifiedStop } = options
  // This process has no SSH PTY provider and cannot prove remote terminals stopped.
  if (connectionId) {
    throw new Error(`PTY provider unavailable for worktree deletion: ${worktreeId}`)
  }
  const teardownResult = await killAllProcessesForWorktree(worktreeId, {
    runtime,
    // Path-derived IDs repeat across hosts; exact ownership prevents ambiguous selectors or cross-host sweeps.
    resolvedWorktreeId: worktreeId,
    localProvider: getLocalPtyProvider(),
    onPtyStopped: clearProviderPtyState,
    requirePhysicalStop: true,
    // Only explicit Force Delete may waive PTY-stop proof; ordinary force confirmation must remain strict.
    ...(allowUnverifiedStop ? { allowUnverifiedStop: true } : {})
  })
  // Count structured-chat closures even when no PTY stopped so teardown remains observable.
  const structuredStopped = teardownResult.structuredStopped ?? 0
  const total =
    teardownResult.runtimeStopped +
    teardownResult.providerStopped +
    teardownResult.registryStopped +
    structuredStopped
  if (total > 0) {
    console.info(
      `[worktree-teardown] ${worktreeId} killed runtime=${teardownResult.runtimeStopped} provider=${teardownResult.providerStopped} registry=${teardownResult.registryStopped} structured=${structuredStopped}`
    )
  }
}

// Persisted worktree ownership outranks repo fallback; teardown and metadata purge must target the same host.
export function resolveWorktreeRemovalOwnerHostId(
  store: Store,
  worktreeId: string,
  repo: Repo | undefined,
  fallbackHostId?: ExecutionHostId
): ExecutionHostId | undefined {
  return (
    fallbackHostId ??
    (repo ? getRepoExecutionHostId(repo) : store.getWorktreeMeta(worktreeId)?.hostId)
  )
}

export function removeWorktreeMetadataAndTransientState(
  {
    store,
    runtime,
    entryPoint = 'worktree-removal'
  }: {
    store: Store
    runtime: Pick<OrcaRuntimeService, 'releaseRemovedWorktreeHostSessions'>
    entryPoint?: 'worktree-removal' | 'folder-removal'
  },
  worktreeId: string,
  hostId?: ExecutionHostId,
  snapshotPruneBatchId?: string,
  // Why: forget and folder removal keep the directory on disk, so only checkout deletes drop trust.
  options: { dropAgentTrust?: boolean } = {}
): Promise<void> {
  const persistedHostId = store.getWorktreeMeta(worktreeId)?.hostId
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const worktreeOwnedByOtherHost = Boolean(hostId && persistedHostId && persistedHostId !== hostId)
  const preservesSameIdOwner =
    worktreeOwnedByOtherHost ||
    Boolean(hostId && hasWorktreeRemovalRepoOwnerOnOtherHost(store, repoId, hostId))
  // Path-derived IDs are reusable; retire old process state before a new workspace can inherit it.
  removeWorktreeMetaRow(store, worktreeId, hostId)
  // Status retirement is host/pane-scoped, even when another owner keeps the same workspace ID.
  agentHookServer.dropStatusEntriesForRemovedWorktree(worktreeId, hostId ?? persistedHostId)
  // Why: trust is keyed by this path in local files; another host's repo copy doesn't use it.
  const pretrustDrop =
    options.dropAgentTrust && !worktreeOwnedByOtherHost
      ? dropOrcaCreatedAgentTrustForRemovedWorktree(worktreeId)
      : undefined
  if (!preservesSameIdOwner) {
    dropRemovedWorktreeProcessState(worktreeId)
    // Keep Electron-dependent desktop PR cleanup outside the runtime-shared drop.
    pruneWorktreePRRefreshAliases(worktreeId)
    // Paired clients can own browser sessions here; retire them with the workspace.
    runtime.releaseRemovedWorktreeHostSessions(worktreeId, entryPoint)
  }
  pruneRemovedWorktreeSnapshots(
    store.getProfileStorageDirectory(),
    worktreeId,
    hostId,
    snapshotPruneBatchId
  )
  return pretrustDrop ?? Promise.resolve()
}

/** The purge for removals that deleted the checkout; also drops the workspace trust Orca wrote for it. */
export function removeDeletedCheckoutMetadataAndTransientState(
  context: Parameters<typeof removeWorktreeMetadataAndTransientState>[0],
  worktreeId: string,
  hostId?: ExecutionHostId,
  snapshotPruneBatchId?: string
): Promise<void> {
  return removeWorktreeMetadataAndTransientState(
    context,
    worktreeId,
    hostId,
    snapshotPruneBatchId,
    {
      dropAgentTrust: true
    }
  )
}
