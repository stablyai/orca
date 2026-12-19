import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { BranchTipChecks } from '../../../../shared/github/checks/check-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import {
  withGitHubRepoExecution,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import { noteRepositoryRateLimitSpend } from '../../api/rate-limit'
import { assertRateLimitBudget } from '../lookup/pr-lookup-rate-limit'
import { GITHUB_WORK_ITEMS_SSH_REMOTE_REQUIRED_MESSAGE } from '../../../../shared/github/work-items/work-item-ssh-error'
import { readRestPRCheckObservation } from './rest-pr-check-observation'

const commitSchema = lazyZodSchema(() =>
  z.object({ sha: z.string().min(7), html_url: z.string().nullish() })
)

/** Read the remote tip of a branch and its check runs, independent of the local checkout. */
export function getBranchTipChecks(
  repoPath: string,
  branch: string,
  options?: { noCache?: boolean },
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<BranchTipChecks> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
      repoPath,
      null,
      connectionId,
      localGitOptions
    )
    if (!ownerRepo) {
      throw new Error(GITHUB_WORK_ITEMS_SSH_REMOTE_REQUIRED_MESSAGE)
    }
    await assertRateLimitBudget('core', ownerRepo, ghOptions)
    const { stdout } = await ghExecFileAsync(
      [
        'api',
        ...(options?.noCache ? [] : ['--cache', '60s']),
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/commits/${encodeURIComponent(branch)}`
      ],
      { ...ghOptions, ...githubHostExecOptions(ownerRepo) }
    )
    noteRepositoryRateLimitSpend(ownerRepo, 'core', 1, ghOptions)
    const { sha, html_url } = commitSchema.parse(JSON.parse(stdout))
    const observation = await readRestPRCheckObservation(
      ownerRepo,
      sha,
      ghOptions,
      options?.noCache
    )
    if (!observation) {
      throw new Error('Could not read checks for the branch tip.')
    }
    return { sha, url: html_url ?? null, repository: ownerRepo, checks: observation.checks }
  })
}
