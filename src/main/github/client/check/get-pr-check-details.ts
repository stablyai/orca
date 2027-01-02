import type { PRCheckRunDetails } from '#shared/github/checks/check-types'
import { acquire, release } from '../../execution/github-operation-slots'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import type { GhExecOptions } from './../github-exec-scope'
import { isNotFoundGhError } from './../gh-error-predicates'
import {
  nullableNumber,
  nullableString,
  mapWorkflowJobs,
  getWorkflowRunIdFromCheckRun,
  parseActionsJobId
} from './check-detail-field-mapping'
import { createCheckAnnotationReader } from './check-annotation-pages'
import { readWorkflowJobs } from './check-workflow-jobs'
import { rethrowCheckDetailsAbort, waitForCheckDetailsResolution } from './check-details-abort'
import { attachFailedJobLogTails } from './check-job-log-tails'
import { startCheckDetailsDeadline } from './check-details-request-deadline'
import { createCheckMetadataReader, type CheckMetadataReader } from './check-metadata-reader'
import { createCheckDetailsAdmissionLifetime } from './check-details-admission-lifetime'
import { snapshotCheckJobLogExecution } from './check-job-log-execution'
import { isCheckRunsPermissionDenied } from './rest-pr-check-pages'

type CheckRunRead = {
  checkRun: Record<string, unknown> | null
  output: Record<string, unknown> | null
  annotations: PRCheckRunDetails['annotations']
  /** Absent when GitHub refused the check run and its job was read instead. */
  annotationReader?: ReturnType<typeof createCheckAnnotationReader>
}

async function readCheckRun(
  metadata: CheckMetadataReader,
  repoApiPath: string,
  checkRunId: number,
  signal: AbortSignal
): Promise<CheckRunRead> {
  const checkRunPath = `${repoApiPath}/check-runs/${checkRunId}`
  let readRefused = false
  const { stdout } = await metadata.fetch(['api', checkRunPath]).catch((err: unknown) => {
    if (!isCheckRunsPermissionDenied(err)) {
      throw err
    }
    // Why: fine-grained tokens can't read check runs, but a job's id is its check run's id.
    readRefused = true
    return metadata.fetch(['api', `${repoApiPath}/actions/jobs/${checkRunId}`])
  })
  const parsed: unknown = JSON.parse(stdout)
  const checkRun: Record<string, unknown> | null =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? Object.fromEntries(Object.entries(parsed))
      : null
  const output: Record<string, unknown> | null =
    checkRun?.output && typeof checkRun.output === 'object'
      ? Object.fromEntries(Object.entries(checkRun.output))
      : null
  if (readRefused) {
    await metadata.waitPrevious()
    return { checkRun, output, annotations: [] }
  }
  const annotationReader = createCheckAnnotationReader(
    (query, pageSignal) =>
      metadata.fetch(['api', `${checkRunPath}/annotations?${query}`], pageSignal),
    checkRun?.status === 'completed' ? nullableNumber(output?.annotations_count) : null,
    signal
  )
  const annotations = await annotationReader.readFirstPage()
  await metadata.waitPrevious()
  return { checkRun, output, annotations, annotationReader }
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
  const deadline = startCheckDetailsDeadline(callerSignal)
  const { signal } = deadline
  let admission: ReturnType<typeof createCheckDetailsAdmissionLifetime> | undefined
  try {
    const resolved = await waitForCheckDetailsResolution(
      resolveGitHubRepoExecution(repoPath, args.prRepo, connectionId, localGitOptions),
      signal
    )
    if (!resolved.ownerRepo) {
      return null
    }
    const ownerRepo = resolved.ownerRepo
    const snapshot = snapshotCheckJobLogExecution(ownerRepo, resolved.ghOptions)
    const ghOptions: GhExecOptions = { ...snapshot.ghOptions, signal }
    await acquire(signal)
    admission = createCheckDetailsAdmissionLifetime(release)
    const retainUntil = admission.retainUntil
    const metadata = createCheckMetadataReader(ghOptions, signal, retainUntil)
    const repoApiPath = `repos/${ownerRepo.owner}/${ownerRepo.repo}`
    const opened = args.checkRunId
      ? await readCheckRun(metadata, repoApiPath, args.checkRunId, signal)
      : undefined
    const checkRun = opened?.checkRun ?? null
    const output = opened?.output ?? null
    let annotations = opened?.annotations ?? []

    const workflowRunId = args.workflowRunId ?? getWorkflowRunIdFromCheckRun(checkRun)
    const detailsUrl = nullableString(checkRun?.details_url) ?? args.url ?? null
    let jobs: PRCheckRunDetails['jobs'] | undefined
    if (workflowRunId) {
      try {
        // Why: a refused check-run read already fetched the opened job itself.
        jobs =
          opened && !opened.annotationReader
            ? mapWorkflowJobs({ jobs: [checkRun] })
            : await readWorkflowJobs(
                async (path) => JSON.parse((await metadata.fetch(['api', path])).stdout),
                repoApiPath,
                workflowRunId,
                {
                  checkRunId: args.checkRunId,
                  checkName: args.checkName,
                  linkedJobId: parseActionsJobId(detailsUrl, workflowRunId)
                }
              )
        await metadata.waitPrevious()
        await attachFailedJobLogTails(jobs, ownerRepo, ghOptions, {
          deadlineAt: deadline.deadlineAt,
          executionScope: snapshot.executionScope,
          retainUntil
        })
      } catch (err) {
        rethrowCheckDetailsAbort(signal, err)
        // A 404 is final: the run was deleted, or the status links to another repository's run.
        if (!checkRun && jobs === undefined && !isNotFoundGhError(err)) {
          throw err
        }
        console.warn('getPRCheckDetails', 'workflow_jobs_failed')
      }
      await metadata.waitPrevious()
    }

    if (opened?.annotationReader) {
      annotations = await opened.annotationReader.readLaterPages(deadline.extraPagesSignal)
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
    throw deadline.logFailure()
  } finally {
    deadline.stop()
    admission?.finish()
  }
}
