import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import {
  hostedReviewForBranchReply,
  type HostedReviewForBranchArgs
} from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { readWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { getLocalProjectGhExecOptions } from '../workspaces/execution-host/project-runtime-git-options'
import { guardWslUncPathAccess } from '../wsl/filesystem/wsl-unc-access-gate'
import { readHostedReviewForBranch } from './hosted-review'

/** A task member grants a branch read only. Never register its path for general repository operations. */
export async function readTaskFolderReview(
  store: RuntimeStore,
  worktreeId: string,
  args: Pick<
    HostedReviewForBranchArgs,
    'repoPath' | 'branch' | 'force' | 'userRefresh' | 'reportReadOutcome'
  >
) {
  const meta = readWorktreeMetaForHost(store, worktreeId, LOCAL_EXECUTION_HOST_ID)
  const member = meta?.taskFolderMembers?.find(
    (entry) => entry.kind === 'git' && entry.sourcePath === args.repoPath
  )
  const owner = store.getRepoForHost?.(getRepoIdFromWorktreeId(worktreeId), LOCAL_EXECUTION_HOST_ID)
  if (!owner || !meta?.taskFolderRoot || !member) {
    throw new Error('Access denied: unknown task folder repository')
  }
  const repo = member.repoId
    ? store.getRepoForHost?.(member.repoId, LOCAL_EXECUTION_HOST_ID)
    : undefined
  if (member.repoId && repo?.path !== member.sourcePath) {
    throw new Error('Access denied: repository registration changed')
  }
  // Disk members share the workspace runtime, but never borrow the anchor's account.
  const localGitExecOptions = getLocalProjectGhExecOptions(
    store,
    repo ?? { ...owner, path: member.sourcePath, ghAccount: undefined }
  )
  const read = await guardWslUncPathAccess(
    member.sourcePath,
    () =>
      readHostedReviewForBranch({
        repoPath: member.sourcePath,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        branch: args.branch,
        force: args.force === true,
        userRefresh: args.userRefresh === true,
        localGitExecOptions: { ...localGitExecOptions, admissionTier: 'status' }
      }),
    { wslDistro: localGitExecOptions.wslDistro }
  )
  return hostedReviewForBranchReply(read, args.reportReadOutcome)
}
