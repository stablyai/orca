import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { RuntimeBrowserPart } from '../../../runtime/browser/runtime-browser-part'
import { getLocalPtyProvider } from '../../../providers/pty/registry'
import { clearProviderPtyState } from '../../../ipc/pty/provider/state-cleanup'
import { settleTerminalServiceStart } from '../../../runtime/workspaces/removal/terminal-service-start'
import { differentCheckoutAtPathError } from '#shared/worktree/removal/removal'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'
import { parseWorktreeId } from '../../paths/worktree-logic'
import type { RemoveWorktreeArgs, WorktreeRemovalContext } from './worktree-removal-request'
import { killAllProcessesForWorktree } from '../../../runtime/workspaces/removal/lazy-worktree-teardown'
import type { Store } from '../../../persistence/loading-store/store'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'

import type { Repo } from '#shared/repository/repo-types'
import {
  hasWorktreeRemovalRepoOwnerOnOtherHost,
  resolveWorktreeRemovalRepoOwner
} from '../worktree-removal-repo-owner'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { removeWorktreeMetaRow } from '../../../persistence/host-qualified-worktree-meta'
import { pruneWorktreePRRefreshAliases } from '../../../github/pull-requests/refresh/pr-refresh-coordinator'
import { dropOrcaCreatedAgentTrustForRemovedWorktree } from '../../../runtime/workspaces/removal/worktree-removal-agent-trust-cleanup'
import {
  dropRemovedWorktreeProcessState,
  pruneRemovedWorktreeSnapshots
} from '../worktree-removal-process-cleanup'

/** Call before every other check, as if the request had come later, and go on with the answer: it
 *  names the host the request meant. A workspace recreated under the same id is not the one asked for. */
export async function settleTerminalServiceForRemoval<
  T extends Pick<RemoveWorktreeArgs, 'worktreeId' | 'hostId'>
>({ store, runtime }: WorktreeRemovalContext, args: T): Promise<T> {
  const { repoId, worktreePath } = parseWorktreeId(args.worktreeId)
  let { hostId } = args
  let known = Boolean(hostId && store.getRepoForHost(repoId, hostId))
  if (!hostId) {
    const owner = resolveWorktreeRemovalRepoOwner(store, repoId)
    if (owner.kind === 'ambiguous') {
      return args
    }
    if (owner.kind === 'resolved') {
      hostId = getRepoExecutionHostId(owner.repo)
      known = true
    }
  }
  const asked = worktreeHostIdentity(store, args.worktreeId, hostId)
  if (!known && !asked.identityKey) {
    // Nothing to name yet: the caller answers now, never about what arrives during a wait.
    return args
  }
  await settleTerminalServiceStart(runtime, asked.hostId)
  const { identityKey } = worktreeHostIdentity(store, args.worktreeId, asked.hostId)
  if (asked.identityKey && identityKey && identityKey !== asked.identityKey) {
    throw differentCheckoutAtPathError(worktreePath)
  }
  return asked.hostId ? { ...args, hostId: asked.hostId } : args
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
    runtime: { parts: { browser: Pick<RuntimeBrowserPart, 'releaseRemovedWorktreeHostSessions'> } }
    entryPoint?: 'worktree-removal' | 'folder-removal'
  },
  worktreeId: string,
  hostId?: ExecutionHostId,
  snapshotPruneBatchId?: string,
  // Why: forget and folder removal keep the directory on disk, so only checkout deletes drop trust.
  options: { dropAgentTrust?: boolean; unstampedOrphanOnly?: boolean } = {}
): Promise<void> {
  const persistedHostId = store.getWorktreeMeta(worktreeId)?.hostId
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const worktreeOwnedByOtherHost = Boolean(
    (hostId && persistedHostId && persistedHostId !== hostId) ||
    (options.unstampedOrphanOnly && persistedHostId)
  )
  let orphanPreservedHostQualifiedAlias = false
  if (options.unstampedOrphanOnly) {
    store.removeUnhostedWorktreeMeta(worktreeId, {
      preserveHostQualifiedAliases: true,
      onPreserved: () => {
        orphanPreservedHostQualifiedAlias = true
      }
    })
  } else {
    removeWorktreeMetaRow(store, worktreeId, hostId)
  }
  const preservesSameIdOwner =
    worktreeOwnedByOtherHost ||
    orphanPreservedHostQualifiedAlias ||
    Boolean(hostId && hasWorktreeRemovalRepoOwnerOnOtherHost(store, repoId, hostId))
  // Status retirement is host/pane-scoped, even when another owner keeps the same workspace ID.
  if (!options.unstampedOrphanOnly || !preservesSameIdOwner) {
    agentHookServer.dropStatusEntriesForRemovedWorktree(worktreeId, hostId ?? persistedHostId)
  }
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
    runtime.parts.browser.releaseRemovedWorktreeHostSessions(worktreeId, entryPoint)
  }
  if (!options.unstampedOrphanOnly || !preservesSameIdOwner) {
    pruneRemovedWorktreeSnapshots(
      store.getProfileStorageDirectory(),
      worktreeId,
      hostId,
      snapshotPruneBatchId
    )
  }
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
