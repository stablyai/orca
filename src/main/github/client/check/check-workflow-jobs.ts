import type { PRCheckRunDetails } from '../../../../shared/github/checks/check-types'
import { mapWorkflowJobs, nullableNumber } from './check-detail-field-mapping'

export async function readWorkflowJobs(
  fetchJson: (path: string) => Promise<unknown>,
  repoApiPath: string,
  workflowRunId: number,
  target: { checkRunId?: number; checkName?: string }
): Promise<PRCheckRunDetails['jobs']> {
  const firstPage = await fetchJson(
    `${repoApiPath}/actions/runs/${workflowRunId}/jobs?per_page=100`
  )
  if (!target.checkRunId) {
    return mapWorkflowJobs(firstPage, target.checkName)
  }
  const listedJobs = mapWorkflowJobs(firstPage)
  // Why: a check run's id is its job's id, so it names the job even when matrix names repeat.
  const openedJob = listedJobs.find((job) => job.id === target.checkRunId)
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
      const job = await fetchJson(`${repoApiPath}/actions/jobs/${target.checkRunId}`)
      return mapWorkflowJobs({ jobs: [job] })
    } catch {
      // Why: a 404 means the check run is not a job (e.g. a test-reporter check); keep page 1.
    }
  }
  return mapWorkflowJobs(firstPage, target.checkName)
}
