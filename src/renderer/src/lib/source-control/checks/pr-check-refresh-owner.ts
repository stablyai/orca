import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { acceptPRCheckObservation } from '../../../../../shared/github/checks/complete-pr-check-owner'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { capturePRCheckContract } from './pr-check-observation-contract'
import { getGitHubSourceRuntimeTarget } from '../../work-items/github/github-source-runtime-context'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '../../work-items/github/github-work-item-source-lookup'

export async function readPRCheckRefreshOwner(args: {
  repoPath: string | null
  repoId: string
  sourceContext?: TaskSourceContext | null
  ownerRepo: GitHubOwnerRepo | null
  item: GitHubWorkItem
  accepts: () => boolean
}) {
  const contract = capturePRCheckContract(
    readRuntimeStatuses,
    getGitHubSourceRuntimeTarget(args.sourceContext),
    args.sourceContext
  )
  const current = () => args.accepts() && contract.current()
  if (!contract.complete || !args.ownerRepo) {
    return { current, rpcOptions: contract.rpcOptions }
  }
  try {
    const owner = await lookupGitHubWorkItemByOwnerRepoForSource({
      repoPath: args.repoPath ?? '',
      repoId: args.repoId,
      sourceContext: args.sourceContext,
      ...args.ownerRepo,
      number: args.item.number,
      type: 'pr',
      accepts: current,
      checkContract: contract,
      // Only a Refresh or rerun click reads this, so it may start a stopped WSL distro (E9).
      wakeWslDistro: true
    })
    return { current, owner: owner ?? undefined, rpcOptions: contract.rpcOptions }
  } catch (error) {
    return {
      current,
      error,
      owner:
        acceptPRCheckObservation({ ...args.item, checksSummary: undefined }, null, {
          ...contract,
          current: current(),
          trusted: false
        }) ?? undefined,
      rpcOptions: contract.rpcOptions
    }
  }
}
