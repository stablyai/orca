import type { CheckStatus } from '../../shared/github/pull-requests/pull-request-types'
import { requestJsonAtBase } from './api-request'
import { deriveGiteaCommitStatus, type RawGiteaCombinedStatus } from './pull-request-mappers'

const STATUS_PAGE_LIMIT = 50
const MAX_STATUS_PAGES = 5

/** Gitea computes `state` from the requested page only, newest update first, so early failures come last. */
export async function readGiteaCommitStatus(
  baseUrl: string,
  statusPath: string
): Promise<CheckStatus> {
  let combined: CheckStatus = 'neutral'
  let read = 0
  for (let page = 1; page <= MAX_STATUS_PAGES; page++) {
    let total = 0
    const data = await requestJsonAtBase<RawGiteaCombinedStatus>(baseUrl, statusPath, {
      searchParams: { page, limit: STATUS_PAGE_LIMIT },
      onResponse: (response) => {
        total = Number(response.headers.get('x-total-count'))
      }
    })
    if (!data) {
      break
    }
    const status = deriveGiteaCommitStatus(data)
    if (status === 'failure') {
      return status
    }
    if (status === 'pending' || combined === 'neutral') {
      combined = status
    }
    read += data.statuses?.length ?? 0
    if (read >= total) {
      return combined
    }
  }
  // Unread pages may hold a failing check, so a green prefix is not green.
  return combined === 'success' ? 'neutral' : combined
}
