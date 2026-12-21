import type {
  CreateStackedHostedReviewInput,
  CreateStackedHostedReviewResult
} from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { getStoredRepoExecutionHostId } from '../../../workspaces/execution-host/repo-execution-host'
import { createStackedHostedReview } from '../../../source-control/stacked-hosted-review-creation'
import type {
  RuntimeHostedReviewCommandsDeps,
  HostedReviewTargetArgs
} from './runtime-hosted-review-commands'

export async function runCreateStackedHostedReview(
  deps: RuntimeHostedReviewCommandsDeps,
  args: CreateStackedHostedReviewInput & HostedReviewTargetArgs
): Promise<CreateStackedHostedReviewResult> {
  const { repo, repoPath } = await deps.resolveTarget(args)
  const executionOptions = deps.getExecutionOptions(repo, 'interactive')
  const result = await createStackedHostedReview(
    repoPath,
    {
      provider: args.provider,
      base: args.base,
      head: args.head,
      title: args.title,
      body: args.body,
      draft: args.draft,
      ...(args.useTemplate !== undefined ? { useTemplate: args.useTemplate } : {})
    },
    getStoredRepoExecutionHostId(repo),
    executionOptions
  )
  if (result.ok) {
    deps.recordCreated(repo.id, result.number, result.url)
  }
  return result
}
