import {
  mapCheckRunRESTConclusion,
  mapCheckStatus
} from '#shared/github/checks/check-run-state-mapping'
import type { PRCheckRunDetails } from '#shared/github/checks/check-types'
import { sanitizeCheckJobLogExcerpt } from '#shared/source-control/checks/logs/check-job-log-excerpt'

// Hosts send GitHub's raw check state, which older clients rely on.
export function normalizeCheckRunDetails(
  details: PRCheckRunDetails | null
): PRCheckRunDetails | null {
  if (!details) {
    return details
  }
  const status = details.status ?? (details.conclusion ? 'completed' : null)
  return {
    ...details,
    status: status && mapCheckStatus(status),
    conclusion: status && mapCheckRunRESTConclusion(status, details.conclusion),
    jobs: details.jobs.map((job) =>
      typeof job.logTail === 'string'
        ? { ...job, logTail: sanitizeCheckJobLogExcerpt(job.logTail) }
        : job
    )
  }
}
