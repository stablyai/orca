import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import { BITBUCKET_DRAFT_CREATION_HOST_TIMEOUT_MS } from '../../shared/source-control/hosted-review/bitbucket-draft-creation-budget'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult
} from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewExecutionOptions } from '../source-control/hosted-review-git-options'
import { HostedReviewApiRequestError } from '../source-control/hosted-review-api-request'

export function assertBitbucketDraftCreationBudget(options: HostedReviewExecutionOptions): void {
  if (
    options.bitbucketDraftDeadline !== undefined &&
    Date.now() >= options.bitbucketDraftDeadline
  ) {
    throw new HostedReviewApiRequestError(
      'Draft creation deadline reached; inspect Bitbucket before trying again.',
      { unconfirmed: true }
    )
  }
}

export async function withBitbucketDraftCreationBudget(
  input: CreateHostedReviewInput,
  options: HostedReviewExecutionOptions,
  operation: (options: HostedReviewExecutionOptions) => Promise<CreateHostedReviewResult>
): Promise<CreateHostedReviewResult> {
  if (input.provider !== 'bitbucket' || input.draft !== true) {
    return operation(options)
  }
  const bitbucketDraftDeadline =
    options.bitbucketDraftDeadline ?? Date.now() + BITBUCKET_DRAFT_CREATION_HOST_TIMEOUT_MS
  const boundedOptions = { ...options, bitbucketDraftDeadline }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    assertBitbucketDraftCreationBudget(boundedOptions)
    return await Promise.race([
      operation(boundedOptions),
      new Promise<CreateHostedReviewResult>((resolve) => {
        timer = setTimeout(
          () =>
            resolve({
              ok: false,
              code: 'unknown_completion',
              error:
                'Draft creation could not be confirmed in time. Inspect Bitbucket before trying again.'
            }),
          Math.max(1, bitbucketDraftDeadline - Date.now())
        )
      })
    ])
  } catch (error) {
    if (error instanceof HostedReviewApiRequestError && error.unconfirmed) {
      return { ok: false, code: 'unknown_completion', error: error.message }
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export function boundBitbucketDraftCreation(
  operation: (
    repoPath: string,
    input: CreateHostedReviewInput,
    executionHostId: ExecutionHostId,
    options: HostedReviewExecutionOptions
  ) => Promise<CreateHostedReviewResult>
) {
  return (
    repoPath: string,
    input: CreateHostedReviewInput,
    executionHostId: ExecutionHostId,
    options: HostedReviewExecutionOptions = {}
  ) =>
    withBitbucketDraftCreationBudget(input, options, (bounded) =>
      operation(repoPath, input, executionHostId, bounded)
    )
}

export function boundBitbucketDraftRequest<T extends CreateHostedReviewInput>(
  operation: (args: T, budget: HostedReviewExecutionOptions) => Promise<CreateHostedReviewResult>
) {
  return (args: T) =>
    withBitbucketDraftCreationBudget(args, {}, (budget) => operation(args, budget))
}
