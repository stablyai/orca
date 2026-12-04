import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { orderTerminalRowsByTabGroups } from '../../../../shared/workspace-layout/terminal-topology/terminal-row-order'
import { pruneWorkspaceSessionBrowserHistory } from '../../../../shared/workspace-session/workspace-session-browser-history'
import { withoutRedundantGlobalFields } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { pruneLocalTerminalScrollbackBuffers } from '../../../../shared/workspace-session/workspace-session-terminal-buffers'
import { sanitizeWorkspaceSessionTerminalRetirements } from '../../../runtime/terminal/surface/mobile-session-terminal-persistence-retirement'
import { dropClosedTerminalTabs } from '../../closed-terminal-tab-write-fence'
import { preserveRuntimeAuthoredWorkspaceSessionFields } from '../../runtime-authored-workspace-session-fields'
import { scheduleSave } from '../profile-writing/write-scheduling'
import {
  keepRuntimePartitionRevisions,
  runtimePartitionFencePrior
} from './runtime-partition-topology-fence'
import {
  getSessionHostPartitionOperationsContext,
  type SessionHostPartitionOperations,
  withRequiredWorkspaceSessionMaps
} from './session-host-partitions'
import {
  preserveMissingWorkspaceSessionTerminalBindings,
  sshTargetIdForWorkspaceSessionHost
} from './workspace-session-terminal-binding-replay'
import {
  membershipRewritesFor,
  withStoreRewrites,
  type WrittenWorkspaceScope
} from './workspace-session-write-listeners'

export function setHostWorkspaceSession(
  owner: SessionHostPartitionOperations,
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  written?: WrittenWorkspaceScope
): void {
  const { runtime, bindingRecovery, scheduling } = getSessionHostPartitionOperationsContext(owner)
  const persisted = runtime.state.workspaceSessionsByHostId?.[hostId]
  const prior = persisted ? withRequiredWorkspaceSessionMaps(persisted) : undefined
  const rewrites = membershipRewritesFor(written)
  // Empty host slices omit maps that retirement/rebase checks iterate.
  session = withRequiredWorkspaceSessionMaps(session)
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
  const afterReplay = preserveMissingWorkspaceSessionTerminalBindings(
    session,
    prior,
    bindingRecovery,
    {
      targetIdForWorktree: sshTargetIdForWorkspaceSessionHost(hostId),
      executionHostId: hostId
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
  const nextSession = withRequiredWorkspaceSessionMaps(
    orderTerminalRowsByTabGroups(pruned, rewrites?.worktreeIds)
  )
  const saveScope = scrollbackKept === session ? withStoreRewrites(written, rewrites) : undefined
  if (ORCA_LAYOUT_OWNER_IS_MAIN && persisted && !bindingsReplayed && saveScope) {
    noteSlicedSessionPatch(
      persisted,
      nextSession,
      [...saveScope.workspaces],
      saveScope.refs?.size ? [...saveScope.refs] : undefined
    )
  }
  runtime.state.workspaceSessionsByHostId = {
    ...runtime.state.workspaceSessionsByHostId,
    [hostId]: nextSession
  }
  scheduleSave(
    scheduling,
    ['workspaceSessionsByHostId'],
    hostId,
    // A prune can strip scrollback from workspaces the caller never named.
    saveScope
  )
}
