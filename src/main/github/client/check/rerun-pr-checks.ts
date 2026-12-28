import {
  withGitHubRepoExecution,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import type { GitHubRerunPRChecksResult } from '#shared/github/checks/check-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'

// Keep real error parsing available when tests mock gh-utils.
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { classifyRerunChecksError } from '../../api/gh-error-classification'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import { getPRChecks } from './get-pr-checks'
import { parseActionsRunId } from './check-detail-field-mapping'
import type { ClassifiedError } from '#shared/errors/classified-error'
import { codeHostFailure, classifiedFailure } from '#shared/source-control/code-host-failure-copy'
export async function rerunPRChecks(
  repoPath: string,
  prNumber: number,
  options: {
    headSha?: string
    failedOnly?: boolean
    prRepo?: GitHubApiRepository | null
  } = {},
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubRerunPRChecksResult> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
      repoPath,
      options.prRepo,
      connectionId,
      localGitOptions
    )
    if (!ownerRepo) {
      return codeHostFailure('github.repoUnresolved')
    }

    const checks = await getPRChecks(
      repoPath,
      prNumber,
      options.headSha,
      ownerRepo,
      { noCache: true },
      connectionId,
      localGitOptions
    )
    const candidates = options.failedOnly
      ? checks.filter((check) =>
          ['failure', 'cancelled', 'timed_out'].includes(check.conclusion ?? '')
        )
      : checks
    const workflowRunIds = new Set(
      candidates
        .map((check) => check.workflowRunId ?? parseActionsRunId(check.url))
        .filter((id): id is number => typeof id === 'number')
    )
    const checkRunIds = new Set(
      candidates
        .filter((check) => !check.workflowRunId && !parseActionsRunId(check.url))
        .map((check) => check.checkRunId)
        .filter((id): id is number => typeof id === 'number')
    )

    if (workflowRunIds.size === 0 && checkRunIds.size === 0) {
      return codeHostFailure(
        options.failedOnly ? 'github.noFailedChecks' : 'github.noRerunnableChecks'
      )
    }

    const repoApi = `repos/${ownerRepo.owner}/${ownerRepo.repo}`
    const runAction = options.failedOnly ? 'rerun-failed-jobs' : 'rerun'
    const endpoints = [
      ...[...workflowRunIds].map((id) => `${repoApi}/actions/runs/${id}/${runAction}`),
      ...[...checkRunIds].map((id) => `${repoApi}/check-runs/${id}/rerequest`)
    ]
    let count = 0
    let failure: ClassifiedError | undefined
    await acquire()
    try {
      for (const endpoint of endpoints) {
        try {
          await ghExecFileAsync(['api', '-X', 'POST', endpoint], ghOptions)
          count += 1
        } catch (err) {
          failure = classifyRerunChecksError(extractExecError(err).stderr)
          // One refused run must not hold back the others; these would refuse every run.
          if (['rate_limited', 'network_error', 'permission_denied'].includes(failure.type)) {
            break
          }
        }
      }
      if (!failure) {
        return { ok: true, count }
      }
      // Rerun POSTs are not idempotent; report partial success before the user retries.
      return count > 0
        ? {
            ok: false,
            error: `Started ${count} of ${endpoints.length} reruns, but not the rest: ${failure.detail ?? failure.message}`
          }
        : classifiedFailure(failure)
    } finally {
      release()
    }
  })
}
