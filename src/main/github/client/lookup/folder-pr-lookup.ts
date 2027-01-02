import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { noteRepositoryRateLimitSpend } from '../../api/rate-limit'
import { ownerRepoFromPullRequestUrl, type GhExecOptions } from '../github-exec-scope'
import { isNoPullRequestError } from '../gh-error-predicates'
import {
  PR_LOOKUP_JSON_FIELDS,
  normalizePullRequestLookupData,
  type PullRequestLookupData,
  type PullRequestLookupPolicy
} from './pull-request-lookup-data'
import { hydratePullRequestLookupData } from './pull-request-lookup-hydration'
import type { PRProviderReadOptions } from './shared-pr-provider-reads'

/** Without a known repository, lets gh pick it from the folder it runs in. `selector` is a PR number or a branch. */
export async function lookupPRInFolder(
  selector: string,
  args: {
    ghOptions: GhExecOptions
    executionScope: string
    policy?: PullRequestLookupPolicy
    reads?: PRProviderReadOptions
  }
): Promise<{ data: PullRequestLookupData | null; dataRepo: null }> {
  try {
    noteRepositoryRateLimitSpend(null, 'graphql', 1, args.ghOptions)
    const { stdout } = await ghExecFileAsync(
      ['pr', 'view', selector, '--json', PR_LOOKUP_JSON_FIELDS],
      args.ghOptions
    )
    const parsedData: PullRequestLookupData = JSON.parse(stdout)
    const repository = ownerRepoFromPullRequestUrl(parsedData.url)
    const data = repository
      ? await hydratePullRequestLookupData(
          repository,
          { ...parsedData, checksUnavailable: true },
          args.ghOptions,
          args.executionScope,
          args.reads
        )
      : {
          ...normalizePullRequestLookupData(parsedData),
          statusCheckRollup: [],
          checksUnavailable: true
        }
    return !args.policy || (await args.policy.accepts(data, null))
      ? { data, dataRepo: null }
      : { data: null, dataRepo: null }
  } catch (err) {
    if (isNoPullRequestError(err)) {
      // Stale numbers can refer to deleted PRs or another repository.
      return { data: null, dataRepo: null }
    }
    throw err
  }
}
