import { translate } from '@/i18n/i18n'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import { isUnresolvedOwnerHostId } from '../../../../../shared/execution-host/execution-host'
import { WORKTREE_CREATE_INITIAL_BRANCH_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { CreateInitialBranchResult } from '../../../../../shared/worktree/create-types'
import type { WorktreeCreationRequest } from './pending-worktree-creation'

export async function createInitialBranchForCreationRequest(
  request: Pick<
    WorktreeCreationRequest,
    'repoId' | 'executionHostId' | 'workspaceRunContext' | 'selectedGitMemberIds'
  >
): Promise<CreateInitialBranchResult> {
  const hostId = request.workspaceRunContext?.hostId ?? request.executionHostId
  if (isUnresolvedOwnerHostId(hostId)) {
    throw new Error(
      translate(
        'components.toastFallbacks.createInitialBranchUnresolvedHost',
        'The workspace host is unresolved. Choose a host and try again.'
      )
    )
  }
  const target = hostId
    ? (runtimeRpcTargetForAuthorityKey(hostId) ?? { kind: 'local' as const })
    : runtimeTargetForRepoOwner(useAppStore.getState(), request.repoId)
  if (!target) {
    throw new Error(
      translate(
        'components.toastFallbacks.createInitialBranchUnresolvedHost',
        'The workspace host is unresolved. Choose a host and try again.'
      )
    )
  }

  if (target.kind === 'environment') {
    const supported = await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      WORKTREE_CREATE_INITIAL_BRANCH_RUNTIME_CAPABILITY
    ).catch(() => false)
    if (!supported) {
      throw new Error(
        translate(
          'components.toastFallbacks.createInitialBranchUnsupportedHost',
          'Update Orca on the workspace host to create an initial branch automatically.'
        )
      )
    }
    return callRuntimeRpc<CreateInitialBranchResult>(target, 'worktree.createInitialBranch', {
      repo: request.repoId,
      ...(request.selectedGitMemberIds
        ? { selectedGitMemberIds: request.selectedGitMemberIds }
        : {})
    })
  }

  const createInitialBranch = window.api.worktrees.createInitialBranch
  if (!createInitialBranch) {
    throw new Error(
      translate(
        'components.toastFallbacks.createInitialBranchUnsupportedHost',
        'Update Orca on the workspace host to create an initial branch automatically.'
      )
    )
  }
  return createInitialBranch({
    repoId: request.repoId,
    ...(request.selectedGitMemberIds ? { selectedGitMemberIds: request.selectedGitMemberIds } : {})
  })
}
