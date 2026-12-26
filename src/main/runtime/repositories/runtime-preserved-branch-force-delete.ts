import type { ForceDeleteWorktreeBranchResult } from '../../../shared/worktree/create-types'
import type { GitPushTarget } from '../../../shared/worktree/types'
import { preservedBranchCleanupScopeKey } from '../../../shared/git/branches/preserved-branch-cleanup'
import {
  FOLDER_WORKSPACE_MESSAGE,
  notPendingMessage
} from '../../../shared/git/branches/preserved-branch-force-delete-refusal'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { resolveWorktreeRemovalRepoOwner } from '../../workspaces/removal/worktree-removal-repo-owner'
import { parseExactWorktreeIdSelector } from '../workspaces/catalog/runtime-worktree-selection'

export type PreservedBranchCleanupTarget = {
  worktreeId: string
  hostId?: ExecutionHostId
  branchName: string
  head: string
  cleanupId?: string
  retiring?: boolean
  deleting?: Promise<void>
  pushTarget?: GitPushTarget
}

export async function forceDeletePreservedBranch(
  targets: Map<string, PreservedBranchCleanupTarget>,
  store: RuntimeStore,
  worktreeSelector: string,
  branchName: string,
  expectedHead: string,
  hostId: string | undefined,
  deleteTarget: (worktreeId: string, hostId?: ExecutionHostId) => void,
  cleanupId?: string
): Promise<ForceDeleteWorktreeBranchResult> {
  const removalTarget = parseExactWorktreeIdSelector(worktreeSelector)
  const normalizedHostId = parseExecutionHostId(hostId)?.id
  const exactTarget = removalTarget
    ? targets.get(
        preservedBranchCleanupScopeKey({
          worktreeId: removalTarget.id,
          hostId: normalizedHostId
        })
      )
    : undefined
  const legacyMatches =
    removalTarget && !hostId
      ? [...targets.values()].filter(
          (target) =>
            target.worktreeId === removalTarget.id &&
            target.branchName === branchName &&
            target.head === expectedHead
        )
      : []
  const target = exactTarget ?? (legacyMatches.length === 1 ? legacyMatches[0] : undefined)
  if (
    !removalTarget ||
    !target ||
    target.branchName !== branchName ||
    target.head !== expectedHead ||
    (cleanupId !== undefined && cleanupId !== target.cleanupId)
  ) {
    throw new Error(notPendingMessage(branchName))
  }
  const repoOwner = resolveWorktreeRemovalRepoOwner(store, removalTarget.repoId, target.hostId)
  if (repoOwner.kind === 'ambiguous') {
    throw new Error(
      `Workspace identity is ambiguous across hosts: ${removalTarget.id}. Retry with an explicit host.`
    )
  }
  const repo = repoOwner.kind === 'resolved' ? repoOwner.repo : undefined
  if (!repo) {
    throw new Error('repo_not_found')
  }
  assertWslMoveRepoWritable(store, repo)
  if (isFolderRepo(repo)) {
    throw new Error(FOLDER_WORKSPACE_MESSAGE)
  }

  const sshTargetId = getRepoRoutingConnectionId(repo)
  if (sshTargetId) {
    throw new SshHostNotServedError(sshTargetId)
  }
  const options = getLocalProjectWorktreeGitOptions(store, repo)
  const [{ forceDeleteLocalBranch }, { cleanupUnusedWorktreePushTargetRemote }] = await Promise.all(
    [
      import('../../git/worktrees/removal/worktree-branch-removal'),
      import('../../git/remotes/worktree-push-target-reconciliation')
    ]
  )
  const isPending = () =>
    !target.retiring && targets.get(preservedBranchCleanupScopeKey(target)) === target
  if (!isPending() || target.deleting) {
    throw new Error(notPendingMessage(branchName))
  }
  target.deleting = forceDeleteLocalBranch(
    repo.path,
    target.branchName,
    target.head,
    (argv, cwd) =>
      gitExecFileAsync(argv, {
        cwd,
        ...options,
        terminationBarrier: true,
        ...(argv[0] === 'update-ref' && argv.includes('-d') ? { canStart: isPending } : {})
      }),
    options
  ).then(async () => {
    await cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      removalTarget.id,
      target,
      store,
      options,
      getRepoExecutionHostId(repo)
    )
    if (targets.get(preservedBranchCleanupScopeKey(target)) === target) {
      deleteTarget(removalTarget.id, target.hostId)
    }
  })
  try {
    await target.deleting
  } catch (error) {
    if (!isPending()) {
      throw new Error(notPendingMessage(branchName), { cause: error })
    }
    throw error
  } finally {
    delete target.deleting
  }
  return { deleted: true }
}
