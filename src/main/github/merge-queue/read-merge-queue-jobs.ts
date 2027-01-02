import { mapRestCheckRun } from '../client/check/pr-checks-response-mapping'
import { readRestPRCheckRuns } from '../client/check/rest-pr-check-pages'
import { resolveGitHubRepoExecution } from '../repositories/github-api-repository'
import { githubHostExecOptions } from '../repositories/github-repository-host'
import type { LocalGitExecOptions } from '../repositories/github-repository-identity'
import type { HostedMergeQueueJob } from '#shared/source-control/merge-queue/hosted-merge-queue-types'

/** Check runs of the commit the queue tests for one entry; [] when anything fails. */
/** The jobs, or null when they could not be read. */
export async function readMergeQueueJobs(args: {
  repoPath: string
  connectionId: string | null
  localGitOptions?: LocalGitExecOptions
  sha: string
}): Promise<HostedMergeQueueJob[] | null> {
  if (!/^[0-9a-f]{7,64}$/i.test(args.sha)) {
    return null
  }
  try {
    const execution = await resolveGitHubRepoExecution(
      args.repoPath,
      undefined,
      args.connectionId,
      args.localGitOptions
    )
    const ownerRepo = execution.ownerRepo
    if (!ownerRepo) {
      return null
    }
    const runs = await readRestPRCheckRuns(ownerRepo, args.sha, {
      ...execution.ghOptions,
      ...githubHostExecOptions(ownerRepo)
    })
    return runs.map((run) => {
      const detail = mapRestCheckRun(run)
      return {
        name: detail.name,
        status: detail.status,
        conclusion: detail.conclusion,
        url: detail.url,
        ...(detail.checkRunId !== undefined ? { checkRunId: detail.checkRunId } : {}),
        ...(detail.workflowRunId !== undefined ? { workflowRunId: detail.workflowRunId } : {}),
        ...(detail.startedAt ? { startedAt: detail.startedAt } : {}),
        ...(detail.completedAt ? { completedAt: detail.completedAt } : {})
      }
    })
  } catch (error) {
    console.warn('readMergeQueueJobs', error instanceof Error ? error.message : error)
    return null
  }
}
