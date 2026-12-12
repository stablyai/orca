import {
  withGitHubRepoExecution,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import type { GitHubRerunPRChecksResult } from '../../../../shared/github/checks/check-types'
import { mapWithConcurrencyUntilFailure } from '../../../../shared/concurrency/map-with-concurrency'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'

// Keep real error parsing available when tests mock gh-utils.
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { classifyRerunChecksError } from '../../api/gh-error-classification'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import { getPRChecks } from './get-pr-checks'
import { parseActionsRunId } from './check-detail-field-mapping'
import {
  codeHostFailure,
  classifiedFailure
} from '../../../../shared/source-control/code-host-failure-copy'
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

    let count = 0
    await acquire()
    try {
      const execOptions = {
        ...ghOptions,
        env: { ...process.env, GH_PROMPT_DISABLED: '1' }
      }
      const endpoints: string[] = [
        ...[...workflowRunIds].map((runId) =>
          options.failedOnly
            ? `repos/${ownerRepo.owner}/${ownerRepo.repo}/actions/runs/${runId}/rerun-failed-jobs`
            : `repos/${ownerRepo.owner}/${ownerRepo.repo}/actions/runs/${runId}/rerun`
        ),
        ...[...checkRunIds].map(
          (checkRunId) =>
            `repos/${ownerRepo.owner}/${ownerRepo.repo}/check-runs/${checkRunId}/rerequest`
        )
      ]
      await mapWithConcurrencyUntilFailure(endpoints, 4, async (endpoint) => {
        await ghExecFileAsync(['api', '-X', 'POST', endpoint], execOptions)
        count += 1
      })
      return { ok: true, count }
    } catch (err) {
      const { stderr } = extractExecError(err)
      const classified = classifyRerunChecksError(stderr)
      // Rerun POSTs are not idempotent; report partial success before the user retries.
      return count > 0
        ? {
            ok: false,
            error: `${classified.message} (${count} rerun${count === 1 ? '' : 's'} already started)`
          }
        : classifiedFailure(classified)
    } finally {
      release()
    }
  })
}
