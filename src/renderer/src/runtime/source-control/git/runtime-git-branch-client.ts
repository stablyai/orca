import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { translate } from '@/i18n/i18n'
import type { BranchSwitchTarget } from '../../../../../shared/git/branch-switch-target'
import type {
  RuntimeGitLocalBranches,
  RuntimeGitSwitchResult,
  RuntimeRepoSearchRefs
} from '../../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeGitContext } from './runtime-git-client-context'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'

export async function switchRuntimeGitBranch(
  context: RuntimeGitContext,
  target: BranchSwitchTarget,
  hostLabel = context.target.kind === 'environment'
    ? context.target.environmentId
    : translate('sourceControl.branchPicker.thisComputer', 'this computer'),
  beforeSend?: () => void
): Promise<RuntimeGitSwitchResult> {
  try {
    const params = { worktree: toRuntimeWorktreeSelector(context.worktreeId ?? ''), target }
    return await (beforeSend
      ? callRuntimeRpc(context.target, 'git.switchBranch', params, {
          beforeSend
        })
      : callRuntimeRpc(context.target, 'git.switchBranch', params))
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_254)) {
      throw new Error(
        translate(
          'sourceControl.branchPicker.updateHost',
          'Update Orca on {{host}} to switch branches from here.',
          { host: hostLabel }
        )
      )
    }
    throw error
  }
}
export function listRuntimeGitBranches(
  context: RuntimeGitContext
): Promise<RuntimeGitLocalBranches> {
  // Only opening the branch picker asks, a user act.
  return callRuntimeRpc(context.target, 'git.localBranches', {
    worktree: toRuntimeWorktreeSelector(context.worktreeId ?? ''),
    wakeWslDistro: true
  })
}
export function searchRuntimeRemoteBranches(
  context: RuntimeGitContext,
  repoId: string,
  query: string
): Promise<RuntimeRepoSearchRefs> {
  return callRuntimeRpc(context.target, 'repo.searchRefs', {
    repo: repoId,
    query,
    limit: 50,
    namespace: 'remote'
  })
}
export function branchSwitchExistingBranch(error: unknown): string | null {
  if (!(error instanceof RuntimeRpcCallError)) {
    return null
  }
  const data = error.response.error.data
  return typeof data === 'object' &&
    data !== null &&
    'existingBranch' in data &&
    typeof data.existingBranch === 'string'
    ? data.existingBranch
    : null
}
