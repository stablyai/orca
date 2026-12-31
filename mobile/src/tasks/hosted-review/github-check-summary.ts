import { summarizeProviderChecks } from '#shared/source-control/checks/provider-check-summary'
import type { ProviderCheckSummary as GitHubCheckSummary } from '#shared/github/pull-requests/pull-request-types'

type GitHubCheckLike = {
  status: string
  conclusion?: string | null
}

// Use the desktop classifier so skipped checks cannot disagree across mobile and desktop.
export function buildGitHubCheckSummary(checks: GitHubCheckLike[]): GitHubCheckSummary {
  const summary = summarizeProviderChecks(checks)
  // Detail lists do not prove completeness; only whole-PR reads publish cancellation metadata.
  delete summary.cancelled
  return summary
}
