import {
  withGitHubRepoExecution,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import { githubRepositoryWebHost } from '../../repositories/github-repository-host'
import { normalizePRCheckHeadSha } from '#shared/github/checks/pr-check-head'
import { resolveRerunCheckTarget } from '#shared/github/checks/rerun-check-target'
import type {
  GitHubRerunPRCheckInput,
  GitHubRerunPRChecksResult
} from '#shared/github/checks/check-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'

// Keep real error parsing available when tests mock gh-utils.
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { classifyRerunChecksError } from '../../api/gh-error-classification'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import { getPRChecksObservation } from './get-pr-checks'
import { parseActionsRunId } from './check-detail-field-mapping'
import type { ClassifiedError } from '#shared/errors/classified-error'
import { codeHostFailure, classifiedFailure } from '#shared/source-control/code-host-failure-copy'
export async function rerunPRChecks(
  repoPath: string,
  prNumber: number,
  options: {
    headSha?: string
    /** The commit whose checks the user saw. Older phones send only the worktree HEAD as headSha. */
    expectedHeadSha?: string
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

    const expected = normalizePRCheckHeadSha(options.expectedHeadSha)
    const observation = await getPRChecksObservation(
      repoPath,
      prNumber,
      options.headSha,
      ownerRepo,
      { noCache: true },
      connectionId,
      localGitOptions
    )
    const { checks } = observation
    const observedSummaryHead = normalizePRCheckHeadSha(observation.summary?.headSha)
    let sawDifferentHead = Boolean(
      expected && observedSummaryHead && observedSummaryHead !== expected
    )
    const candidates = checks.filter((check) => {
      const observed = normalizePRCheckHeadSha(check.observedHeadSha) ?? observedSummaryHead
      // The gh pr checks fallback has no commit to compare.
      if (expected && observed && observed !== expected) {
        sawDifferentHead = true
        return false
      }
      return (
        !options.failedOnly ||
        ['failure', 'cancelled', 'timed_out'].includes(check.conclusion ?? '')
      )
    })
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
      if (sawDifferentHead) {
        return codeHostFailure('github.checksHeadChanged')
      }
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
          // Only a refusal of this one run leaves the others worth asking for.
          if (failure.type !== 'validation_error' && failure.type !== 'not_found') {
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
            error: `${failure.message} (${count} rerun${count === 1 ? '' : 's'} already started)`
          }
        : classifiedFailure(failure)
    } finally {
      release()
    }
  })
}

export async function rerunPRCheck(
  repoPath: string,
  input: GitHubRerunPRCheckInput,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  signal?: AbortSignal
): Promise<GitHubRerunPRChecksResult> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
      repoPath,
      input.prRepo,
      connectionId,
      localGitOptions
    )
    signal?.throwIfAborted()
    if (!ownerRepo) {
      return codeHostFailure('github.repoUnresolved')
    }
    const target = resolveRerunCheckTarget(input, {
      ...ownerRepo,
      host: githubRepositoryWebHost(ownerRepo)
    })
    if (!target) {
      return codeHostFailure('invalidRequest', 'Could not identify a single check to rerun.')
    }

    const root = `repos/${ownerRepo.owner}/${ownerRepo.repo}`
    const jobPath = `${root}/actions/jobs/${target.id}`
    let rerequest = target.kind === 'check'
    let admitted = false
    try {
      await acquire(signal)
      admitted = true
      signal?.throwIfAborted()
      if (target.kind === 'verify') {
        const response = await ghExecFileAsync(['api', jobPath], {
          ...ghOptions,
          signal,
          idempotent: false,
          wslUrgent: false
        }).catch((err: unknown) => {
          // A workflow reporter can create a check that has no corresponding Actions job.
          if (
            target.allowRerequest &&
            !(err instanceof Error && err.name === 'AbortError') &&
            /\(HTTP 404\)\s*$/i.test(extractExecError(err).stderr)
          ) {
            return null
          }
          throw err
        })
        signal?.throwIfAborted()
        if (response === null) {
          rerequest = true
        } else {
          const job: unknown = JSON.parse(response.stdout)
          if (
            !job ||
            typeof job !== 'object' ||
            !('id' in job) ||
            job.id !== target.id ||
            !('run_id' in job) ||
            job.run_id !== target.runId
          ) {
            return codeHostFailure(
              'invalidRequest',
              'The job does not match the selected workflow run.'
            )
          }
        }
      }
      const endpoint = rerequest ? `${root}/check-runs/${target.id}/rerequest` : `${jobPath}/rerun`
      signal?.throwIfAborted()
      await ghExecFileAsync(['api', '-X', 'POST', endpoint], {
        ...ghOptions,
        signal,
        idempotent: false
      })
      return { ok: true, count: 1 }
    } catch (err) {
      signal?.throwIfAborted()
      if (err instanceof Error && err.name === 'AbortError') {
        throw err
      }
      return classifiedFailure(classifyRerunChecksError(extractExecError(err).stderr))
    } finally {
      if (admitted) {
        release()
      }
    }
  })
}
