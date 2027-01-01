import type { PRCheckRunDetails } from '#shared/github/checks/check-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import {
  GITHUB_CHECK_DETAILS_HOST_TIMEOUT_MS,
  GITHUB_CHECK_DETAILS_TIMEOUT_MESSAGE
} from '#shared/github/checks/check-details-deadline'
import type { GhExecOptions } from './../github-exec-scope'
import { isNotFoundGhError } from './../gh-error-predicates'
import {
  nullableNumber,
  nullableString,
  mapCheckAnnotations,
  mapWorkflowJobs,
  getWorkflowRunIdFromCheckRun,
  parseActionsJobId
} from './check-detail-field-mapping'
import { readWorkflowJobs } from './check-workflow-jobs'
import {
  createCheckDetailsAbortError,
  rethrowCheckDetailsAbort,
  waitForCheckDetailsResolution
} from './check-details-abort'
import { attachFailedJobLogTails } from './check-job-log-tails'
import {
  createCheckDetailsAdmissionLifetime,
  runCheckDetailsCall
} from './check-details-admission-lifetime'
import { snapshotCheckJobLogExecution } from './check-job-log-execution'
import { isCheckRunsPermissionDenied } from './rest-pr-check-pages'

const MAX_ANNOTATIONS = 20
const MAX_ANNOTATION_PAGES = 5

function failuresFirst(
  annotations: PRCheckRunDetails['annotations']
): PRCheckRunDetails['annotations'] {
  if (annotations.length <= MAX_ANNOTATIONS) {
    return annotations
  }
  const rank = (annotation: (typeof annotations)[number]): number =>
    annotation.annotationLevel === 'failure' ? 0 : 1
  return annotations.toSorted((left, right) => rank(left) - rank(right)).slice(0, MAX_ANNOTATIONS)
}

export async function getPRCheckDetails(
  repoPath: string,
  args: {
    checkRunId?: number
    workflowRunId?: number
    checkName?: string
    url?: string | null
    prRepo?: GitHubApiRepository | null
  },
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  callerSignal?: AbortSignal
): Promise<PRCheckRunDetails | null> {
  const controller = new AbortController()
  let hostDeadlineExpired = false
  const forwardCallerAbort = (): void => controller.abort(callerSignal?.reason)
  if (callerSignal?.aborted) {
    forwardCallerAbort()
  } else {
    callerSignal?.addEventListener('abort', forwardCallerAbort, { once: true })
  }
  const deadlineAt = Date.now() + GITHUB_CHECK_DETAILS_HOST_TIMEOUT_MS
  const hostDeadline = setTimeout(() => {
    hostDeadlineExpired = true
    controller.abort(new Error(GITHUB_CHECK_DETAILS_TIMEOUT_MESSAGE))
  }, GITHUB_CHECK_DETAILS_HOST_TIMEOUT_MS)
  // Later annotation pages are optional: they run last and must not hold back finished jobs and logs.
  const extraPagesSignal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(Math.floor(GITHUB_CHECK_DETAILS_HOST_TIMEOUT_MS / 3))
  ])
  let admission: ReturnType<typeof createCheckDetailsAdmissionLifetime> | undefined
  try {
    const resolved = await waitForCheckDetailsResolution(
      resolveGitHubRepoExecution(repoPath, args.prRepo, connectionId, localGitOptions),
      controller.signal
    )
    if (!resolved.ownerRepo) {
      return null
    }
    const ownerRepo = resolved.ownerRepo
    const snapshot = snapshotCheckJobLogExecution(ownerRepo, resolved.ghOptions)
    const ghOptions: GhExecOptions = { ...snapshot.ghOptions, signal: controller.signal }
    await acquire(controller.signal)
    admission = createCheckDetailsAdmissionLifetime(release)
    const retainUntil = admission.retainUntil
    let previous: Promise<void> = Promise.resolve()
    const waitPrevious = (signal = controller.signal): Promise<void> =>
      waitForCheckDetailsResolution(previous, signal)
    const fetchMetadata = async (
      argv: string[],
      signal = controller.signal
    ): Promise<{ stdout: string; stderr: string }> => {
      await waitPrevious(signal)
      const call = runCheckDetailsCall(
        (hooks) => ghExecFileAsync(argv, { ...ghOptions, signal }, hooks),
        signal,
        retainUntil
      )
      previous = call.terminated
      return call.result
    }
    let checkRun: Record<string, unknown> | null = null
    let output: Record<string, unknown> | null = null
    let annotations: PRCheckRunDetails['annotations'] = []
    let checkRunReadRefused = false
    const checkRunPath = `repos/${ownerRepo.owner}/${ownerRepo.repo}/check-runs/${args.checkRunId}`
    let annotationTotal: number | null = null
    let annotationOffset = 0
    let annotationsPerPage = 100
    let hasMoreAnnotations = false
    const readAnnotationPage = async (signal: AbortSignal): Promise<boolean> => {
      const fetchPage = () => {
        // A smaller page after truncation must start at the same offset.
        const page = annotationOffset / annotationsPerPage + 1
        return fetchMetadata(
          ['api', `${checkRunPath}/annotations?per_page=${annotationsPerPage}&page=${page}`],
          signal
        )
      }
      const { stdout } = await fetchPage().catch((err: unknown) => {
        if (
          annotationsPerPage === 100 &&
          err instanceof Error &&
          'outputTruncated' in err &&
          err.outputTruncated === true
        ) {
          annotationsPerPage = 20
          return fetchPage()
        }
        throw err
      })
      const batch = mapCheckAnnotations(JSON.parse(stdout))
      annotations = failuresFirst([...annotations, ...batch])
      annotationOffset += batch.length
      return (
        batch.length >= annotationsPerPage &&
        (annotationTotal === null || annotationOffset < annotationTotal) &&
        (annotations.length < MAX_ANNOTATIONS ||
          annotations.some((a) => a.annotationLevel !== 'failure'))
      )
    }
    if (args.checkRunId) {
      const { stdout } = await fetchMetadata(['api', checkRunPath]).catch((err: unknown) => {
        if (!isCheckRunsPermissionDenied(err)) {
          throw err
        }
        // Why: fine-grained tokens can't read check runs, but a job's id is its check run's id.
        checkRunReadRefused = true
        return fetchMetadata([
          'api',
          `repos/${ownerRepo.owner}/${ownerRepo.repo}/actions/jobs/${args.checkRunId}`
        ])
      })
      const parsed: unknown = JSON.parse(stdout)
      checkRun =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? Object.fromEntries(Object.entries(parsed))
          : null
      output =
        checkRun?.output && typeof checkRun.output === 'object'
          ? Object.fromEntries(Object.entries(checkRun.output))
          : null
      annotationTotal =
        checkRun?.status === 'completed' ? nullableNumber(output?.annotations_count) : null
      if (!checkRunReadRefused && annotationTotal !== 0) {
        try {
          hasMoreAnnotations = await readAnnotationPage(controller.signal)
        } catch (err) {
          rethrowCheckDetailsAbort(controller.signal, err)
          console.warn('getPRCheckDetails', 'annotations_failed')
        }
      }
      await waitPrevious()
    }

    const workflowRunId = args.workflowRunId ?? getWorkflowRunIdFromCheckRun(checkRun)
    const detailsUrl = nullableString(checkRun?.details_url) ?? args.url ?? null
    let jobs: PRCheckRunDetails['jobs'] | undefined
    if (workflowRunId) {
      try {
        // Why: a refused check-run read already fetched the opened job itself.
        jobs = checkRunReadRefused
          ? mapWorkflowJobs({ jobs: [checkRun] })
          : await readWorkflowJobs(
              async (path) => JSON.parse((await fetchMetadata(['api', path])).stdout),
              `repos/${ownerRepo.owner}/${ownerRepo.repo}`,
              workflowRunId,
              {
                checkRunId: args.checkRunId,
                checkName: args.checkName,
                linkedJobId: parseActionsJobId(detailsUrl, workflowRunId)
              }
            )
        await waitPrevious()
        await attachFailedJobLogTails(jobs, ownerRepo, ghOptions, {
          deadlineAt,
          executionScope: snapshot.executionScope,
          retainUntil
        })
      } catch (err) {
        rethrowCheckDetailsAbort(controller.signal, err)
        // A 404 is final: the run was deleted, or the status links to another repository's run.
        if (!checkRun && jobs === undefined && !isNotFoundGhError(err)) {
          throw err
        }
        console.warn('getPRCheckDetails', 'workflow_jobs_failed')
      }
      await waitPrevious()
    }

    try {
      for (let page = 2; page <= MAX_ANNOTATION_PAGES && hasMoreAnnotations; page++) {
        hasMoreAnnotations = await readAnnotationPage(extraPagesSignal)
      }
    } catch (err) {
      rethrowCheckDetailsAbort(controller.signal, err)
      console.warn('getPRCheckDetails', 'annotations_failed')
    }

    return {
      name: nullableString(checkRun?.name) ?? args.checkName ?? 'Check',
      status: nullableString(checkRun?.status),
      conclusion: nullableString(checkRun?.conclusion),
      url: nullableString(checkRun?.html_url) ?? args.url ?? null,
      detailsUrl,
      startedAt: nullableString(checkRun?.started_at),
      completedAt: nullableString(checkRun?.completed_at),
      title: nullableString(output?.title),
      summary: nullableString(output?.summary),
      text: nullableString(output?.text),
      annotations,
      jobs: jobs ?? []
    }
  } catch {
    console.warn(
      'getPRCheckDetails',
      hostDeadlineExpired ? 'deadline' : callerSignal?.aborted ? 'cancelled' : 'request_failed'
    )
    if (hostDeadlineExpired && !callerSignal?.aborted) {
      throw new Error(GITHUB_CHECK_DETAILS_TIMEOUT_MESSAGE)
    }
    if (callerSignal?.aborted) {
      throw createCheckDetailsAbortError()
    }
    throw new Error('Could not load check details.')
  } finally {
    clearTimeout(hostDeadline)
    callerSignal?.removeEventListener('abort', forwardCallerAbort)
    admission?.finish()
  }
}
