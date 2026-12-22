import { translate } from '@/i18n/i18n'
import { WORKTREE_CREATE_INITIAL_BRANCH_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type {
  CreateInitialBranchArgs,
  CreateInitialBranchResult
} from '../../../../../shared/worktree/create-types'
import { callRuntimeResult, getRemoteRuntimeStatus } from '../../runtime/client/web-runtime-calls'

/** Paired web clients initialize unborn repos on their host; older hosts lack the method. */
export async function createInitialBranchOnWebHost(
  args: CreateInitialBranchArgs
): Promise<CreateInitialBranchResult> {
  const status = await getRemoteRuntimeStatus()
  if (!status.capabilities?.includes(WORKTREE_CREATE_INITIAL_BRANCH_RUNTIME_CAPABILITY)) {
    throw new Error(
      translate(
        'components.toastFallbacks.createInitialBranchUnsupportedHost',
        'Update Orca on the workspace host to create an initial branch automatically.'
      )
    )
  }
  return callRuntimeResult<CreateInitialBranchResult>('worktree.createInitialBranch', {
    repo: args.repoId,
    ...(args.selectedGitMemberIds ? { selectedGitMemberIds: args.selectedGitMemberIds } : {})
  })
}
