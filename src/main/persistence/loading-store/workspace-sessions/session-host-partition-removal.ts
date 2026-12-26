import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { orderTerminalRowsByTabGroups } from '../../../../shared/workspace-layout/terminal-topology/terminal-row-order'
import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { pruneWorkspaceSessionBrowserHistory } from '../../../../shared/workspace-session/workspace-session-browser-history'
import { withoutRedundantGlobalFields } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { pruneLocalTerminalScrollbackBuffers } from '../../../../shared/workspace-session/workspace-session-terminal-buffers'
import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { sanitizeWorkspaceSessionTerminalRetirements } from '../../../runtime/terminal/surface/mobile-session-terminal-persistence-retirement'
import { dropClosedTerminalTabs } from '../../closed-terminal-tab-write-fence'
import { isWslMoveWorkspaceSessionFrozen } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  workspaceSessionPartitionIdsFor,
  type WorkspaceSessionOwnerRemovalOptions
} from '../../restoring-sessions/session-owner-removal'
import { notifyWorkspaceOwnershipGone } from '../../window-ownership-item-gone'
import { preserveRuntimeAuthoredWorkspaceSessionFields } from '../../runtime-authored-workspace-session-fields'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { TerminalBindingRecoveryOperations } from '../terminal-bindings/terminal-binding-recovery'
import {
  keepRuntimePartitionRevisions,
  noteRuntimeTopologyChange,
  runtimePartitionFencePrior
} from './runtime-partition-topology-fence'
import { withRequiredWorkspaceSessionMaps } from './session-host-partition-reads'
import {
  preserveMissingWorkspaceSessionTerminalBindings,
  sshTargetIdForWorkspaceSessionHost
} from './workspace-session-terminal-binding-replay'
import {
  membershipRewritesFor,
  withStoreRewrites,
  type WrittenWorkspaceScope
} from './workspace-session-write-listeners'

export function groupTargetsBySessionPartition(
  targets: readonly HostWorktreeTarget[]
): Map<WorkspaceSessionPartitionId, Set<string>> {
  const keysByPartition = new Map<WorkspaceSessionPartitionId, Set<string>>()
  for (const target of targets) {
    for (const resolved of workspaceSessionPartitionIdsFor(target.id, target.hostId)) {
      let keys = keysByPartition.get(resolved)
      if (!keys) {
        keys = new Set()
        keysByPartition.set(resolved, keys)
      }
      keys.add(target.id)
    }
  }
  return keysByPartition
}

/** The window holding a missing workspace keeps it: only that window may recover its texts. */
export function notifyOwnershipOfRemovedGone(
  sessions: { getWorkspaceSession(hostId: ExecutionHostId): WorkspaceSessionState },
  targets: readonly HostWorktreeTarget[],
  { keepsUnsavedTexts }: WorkspaceSessionOwnerRemovalOptions
): void {
  for (const { id, hostId } of targets) {
    if (
      !keepsUnsavedTexts?.(id) ||
      !sessions.getWorkspaceSession(hostId).openFilesByWorktree?.[id]
    ) {
      notifyWorkspaceOwnershipGone(hostId, id)
    }
  }
}

export function filterRemovablePartitionOwners(
  worktreeIds: Iterable<string>,
  resolved: WorkspaceSessionPartitionId
): Set<string> {
  const ownerKeys = new Set<string>()
  for (const worktreeId of worktreeIds) {
    // A paused WSL move keeps its local rows for a downgrade.
    if (resolved === LOCAL_EXECUTION_HOST_ID && isWslMoveWorkspaceSessionFrozen(worktreeId)) {
      continue
    }
    ownerKeys.add(worktreeId)
  }
  return ownerKeys
}

export function noteRuntimeTopologyChangesForOwners(
  runtime: Pick<StoreRuntimeState, 'state'>,
  resolved: WorkspaceSessionPartitionId,
  ownerKeys: ReadonlySet<string>,
  advanceTerminalTopologyRevision: boolean | ((ownerKey: string) => boolean)
): void {
  const shouldAdvanceFor =
    typeof advanceTerminalTopologyRevision === 'function'
      ? advanceTerminalTopologyRevision
      : () => advanceTerminalTopologyRevision
  for (const worktreeId of ownerKeys) {
    if (shouldAdvanceFor(worktreeId)) {
      noteRuntimeTopologyChange(runtime, resolved, worktreeId)
    }
  }
}

export function normalizeHostWorkspaceSessionWrite(
  runtime: Pick<StoreRuntimeState, 'state'>,
  bindingRecovery: TerminalBindingRecoveryOperations,
  hostId: WorkspaceSessionPartitionId,
  persisted: WorkspaceSessionState | undefined,
  incoming: WorkspaceSessionState,
  written?: WrittenWorkspaceScope
): {
  nextSession: WorkspaceSessionState
  bindingsReplayed: boolean
  saveScope: WrittenWorkspaceScope | undefined
} {
  const prior = persisted ? withRequiredWorkspaceSessionMaps(persisted) : undefined
  const rewrites = membershipRewritesFor(written)
  // Empty host slices omit maps that retirement/rebase checks iterate.
  let session = withRequiredWorkspaceSessionMaps(incoming)
  // Enforce at this shared boundary: quit staging bypasses per-caller normalization.
  session = dropClosedTerminalTabs(
    preserveRuntimeAuthoredWorkspaceSessionFields(session, prior),
    undefined,
    rewrites?.worktreeIds
  )
  // Each host owns its topology fence; stale renderer snapshots rebase against that host only.
  session = keepRuntimePartitionRevisions(
    hostId,
    sanitizeWorkspaceSessionTerminalRetirements(
      session,
      runtimePartitionFencePrior(runtime, hostId, session, prior),
      rewrites
    ),
    prior
  )
  const executionHostId: ExecutionHostId = executionHostOfPartition(hostId)
  const afterReplay = preserveMissingWorkspaceSessionTerminalBindings(
    session,
    prior,
    bindingRecovery,
    {
      targetIdForWorktree: sshTargetIdForWorkspaceSessionHost(executionHostId),
      executionHostId
    }
  )
  const bindingsReplayed = afterReplay !== session
  session = afterReplay
  const scrollbackKept = pruneLocalTerminalScrollbackBuffers(session, runtime.state.repos)
  // Strip redundant globals on every write so stale snapshots cannot reinject local-owned data.
  const pruned = withoutRedundantGlobalFields(
    pruneWorkspaceSessionBrowserHistory(scrollbackKept),
    runtime.state.workspaceSession
  )
  return {
    nextSession: withRequiredWorkspaceSessionMaps(
      orderTerminalRowsByTabGroups(pruned, rewrites?.worktreeIds)
    ),
    bindingsReplayed,
    // A prune can strip scrollback from workspaces the caller never named.
    saveScope: scrollbackKept === session ? withStoreRewrites(written, rewrites) : undefined
  }
}
