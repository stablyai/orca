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
  ) => Promise<{ values?: unknown; next?: unknown } | null>
): Promise<{
  status: CheckStatus
  checksSummary?: ProviderCheckSummary
  bitbucketBuilds?: BitbucketBuilds
}> {
  const statuses: RawBitbucketBuildStatus[] = []
  let pageRead = false
  let searchParams: Record<string, string> = { pagelen: '100' }
  for (let page = 0; page < MAX_BUILD_STATUS_PAGES; page++) {
    const data = await readPage(searchParams).catch(() => null)
    if (!data || !Array.isArray(data.values) || !data.values.every(isBuildStatus)) {
      break
    }
    pageRead = true
    statuses.push(...data.values.slice(0, 100))
    if (data.values.length > 100) {
      break
    }
    if (data.next == null || data.next === '') {
      return {
        status: deriveBitbucketBuildStatus(statuses),
        checksSummary: summarizeBitbucketBuildStatuses(statuses),
        bitbucketBuilds: { values: statuses.map(mapBitbucketBuild), complete: true }
      }
    }
    // Reuse only the cursor query so credentials never follow a response-supplied host or path.
    const next = typeof data.next === 'string' ? URL.parse(data.next) : null
    if (!next) {
      break
    }
    searchParams = Object.fromEntries(next.searchParams)
  }
  const status = deriveBitbucketBuildStatus(statuses)
  // Unread pages may contain failing checks, so a successful prefix is not a green build.
  return {
    status: status === 'success' ? 'neutral' : status,
    bitbucketBuilds: {
      values: statuses.map(mapBitbucketBuild),
      complete: false,
      ...(pageRead ? {} : { readState: 'unavailable' as const })
    }
  }
}

function isBuildStatus(value: unknown): value is RawBitbucketBuildStatus {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'state') === 'string' &&
    ['name', 'key', 'url', 'uuid'].every((key) => {
      const field = Reflect.get(value, key)
      return field == null || typeof field === 'string'
    })
  )
}
