import type { AppState } from '@/store/types'
import type { WorkspaceAgentTaskGroups } from '../../../../../shared/agent-task-groups/agent-task-groups'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import { WORKTREE_AGENT_TASK_GROUPS_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { assertRuntimeEnvironmentCapability } from '../../../runtime/rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import { translate } from '@/i18n/i18n'
import { runtimeTargetForWorktreeOwner } from '../worktrees/listing/worktree-owner-target'
import { agentTaskGroupHostRow } from './agent-task-group-source'

/** The set the host holds once it answered; null when it holds none. */
export type HostTaskGroupsAnswer = { groups: WorkspaceAgentTaskGroups | null }

/**
 * Offers this device's groups to the workspace's host, which keeps any set it already has, even
 * an emptied one. Why: another device may save groups while this offer is in flight, and the
 * offer carries this device's older copy. Answers with the set the host holds after the write,
 * or null when the host did not save it.
 */
export async function offerAgentTaskGroupsToHost(
  state: AppState,
  workspaceKey: string,
  groups: WorkspaceAgentTaskGroups
): Promise<HostTaskGroupsAnswer | null> {
  const worktreeId = getWorktreeIdFromHostIdentity(workspaceKey)
  const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(workspaceKey)
  const updates = { agentTaskGroups: groups, agentTaskGroupsUnlessSet: true as const }
  const target = runtimeTargetForWorktreeOwner(state, worktreeId, executionHostId)
  if (target.kind === 'local') {
    const meta = await window.api.worktrees.updateMeta({
      worktreeId,
      ...(executionHostId ? { executionHostId } : {}),
      updates
    })
    return meta ? { groups: meta.agentTaskGroups ?? null } : null
  }
  // A host that keeps groups also honors the condition; an older one is not offered them at all.
  await assertRuntimeEnvironmentCapability(
    target.environmentId,
    WORKTREE_AGENT_TASK_GROUPS_RUNTIME_CAPABILITY,
    translate(
      'auto.store.slices.worktrees.metadata.worktree.meta.persist.agentTaskGroups',
      'Update Orca on the host to share task groups with this device'
    )
  )
  const identityKey = agentTaskGroupHostRow(state, worktreeId, executionHostId)?.identity?.key
  const { worktree } = await callRuntimeRpc<{
    worktree?: { agentTaskGroups?: WorkspaceAgentTaskGroups | null }
  }>(
    target,
    'worktree.set',
    {
      worktree: identityKey ? `identity:${identityKey}` : toRuntimeWorktreeSelector(worktreeId),
      ...updates
    },
    { timeoutMs: 15_000 }
  )
  return worktree ? { groups: worktree.agentTaskGroups ?? null } : null
}
