import type { BitbucketBuilds } from '../../shared/bitbucket/build-status'
import type {
  CheckStatus,
  ProviderCheckSummary
} from '../../shared/github/pull-requests/pull-request-types'
import {
  deriveBitbucketBuildStatus,
  summarizeBitbucketBuildStatuses,
  mapBitbucketBuild,
  type RawBitbucketBuildStatus
} from './pull-request-mappers'

const MAX_BUILD_STATUS_PAGES = 5

export async function readBitbucketBuildStatus(
  readPage: (
    searchParams: Record<string, string>
  ) => Promise<{ values?: RawBitbucketBuildStatus[]; next?: string } | null>
): Promise<{
  status: CheckStatus
  checksSummary?: ProviderCheckSummary
  bitbucketBuilds?: BitbucketBuilds
}> {
  const statuses: RawBitbucketBuildStatus[] = []
  let searchParams: Record<string, string> = { pagelen: '100' }
  for (let page = 0; page < MAX_BUILD_STATUS_PAGES; page++) {
    const data = await readPage(searchParams)
    if (!data || !Array.isArray(data.values)) {
      break
    }
    statuses.push(...data.values.slice(0, 100))
    if (data.values.length > 100) {
      break
    }
    if (!data.next) {
      return {
        status: deriveBitbucketBuildStatus(statuses),
        checksSummary: summarizeBitbucketBuildStatuses(statuses),
        bitbucketBuilds: { values: statuses.map(mapBitbucketBuild), complete: true }
      }
    }
    // Reuse only the cursor query so credentials never follow a response-supplied host or path.
    const next = URL.parse(data.next)
    if (!next) {
      break
    }
    searchParams = Object.fromEntries(next.searchParams)
  }
  const status = deriveBitbucketBuildStatus(statuses)
  // Unread pages may contain failing checks, so a successful prefix is not a green build.
  return {
    status: status === 'success' ? 'neutral' : status,
    bitbucketBuilds: { values: statuses.map(mapBitbucketBuild), complete: false }
  }
}
