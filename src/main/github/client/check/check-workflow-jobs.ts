import type { PRCheckRunDetails } from '../../../../shared/github/checks/check-types'
import { mapWorkflowJobs, nullableNumber } from './check-detail-field-mapping'

export async function readWorkflowJobs(
  fetchJson: (path: string) => Promise<unknown>,
  repoApiPath: string,
  workflowRunId: number,
  target: { checkRunId?: number; checkName?: string; linkedJobId?: number }
): Promise<PRCheckRunDetails['jobs']> {
  const { linkedJobId, checkRunId } = target
  if (linkedJobId && (checkRunId === undefined || checkRunId === linkedJobId)) {
    // Why: the run's jobs list defaults to filter=latest, so an earlier attempt's job is missing.
    const job = await fetchJson(`${repoApiPath}/actions/jobs/${linkedJobId}`)
    // Why: a status link can name a job from a different run in this repository.
    if (!job || typeof job !== 'object' || !('run_id' in job) || job.run_id !== workflowRunId) {
      return []
    }
    return mapWorkflowJobs({ jobs: [job] })
  }
  const firstPage = await fetchJson(
    `${repoApiPath}/actions/runs/${workflowRunId}/jobs?per_page=100`
  )
  if (!checkRunId) {
    return mapWorkflowJobs(firstPage, target.checkName)
  }
  const listedJobs = mapWorkflowJobs(firstPage)
  // Why: a check run's id is its job's id, so it names the job even when matrix names repeat.
  const openedJob = listedJobs.find((job) => job.id === checkRunId)
  if (openedJob) {
    return [openedJob]
  }
  const totalCount = nullableNumber(
    firstPage && typeof firstPage === 'object' && 'total_count' in firstPage
      ? firstPage.total_count
      : undefined
  )
  if (totalCount !== null && totalCount > listedJobs.length) {
    try {
      // Why: a run with over 100 jobs lists the opened job past page 1; read it directly.
      const job = await fetchJson(`${repoApiPath}/actions/jobs/${checkRunId}`)
      return mapWorkflowJobs({ jobs: [job] })
    } catch {
      // Why: a 404 means the check run is not a job (e.g. a test-reporter check); keep page 1.
    }
  }
  return mapWorkflowJobs(firstPage, target.checkName)
}
