import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import { PrioritySemaphore } from '../../../../../shared/concurrency/priority-semaphore'
import type {
  GitHubPRFile,
  GitHubPRFileViewedState
} from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../../../shared/github/work-items/work-item-types'
import {
  EMPTY_VIEWED_PATHS,
  touchWorkItemDetailsCache,
  workItemDetailsCache,
  type PRViewedRequest,
  type PRViewedWrites
} from './work-item-details-cache'

// Main runs four GitHub calls at a time; the fourth stays free for the diffs being opened.
const writeSlots = new PrioritySemaphore(3)

/** One click's own requests, out of all the pull request's `writes`. */
type PRViewedClaim = {
  cacheKey: string
  writes: PRViewedWrites
  requests: ReadonlyMap<string, PRViewedRequest>
}

function withViewedStates(
  details: GitHubWorkItemDetails,
  stateOf: (file: GitHubPRFile) => GitHubPRFileViewedState | undefined
): GitHubWorkItemDetails {
  let changed = false
  const files = details.files?.map((file) => {
    const viewerViewedState = stateOf(file)
    if (!viewerViewedState || viewerViewedState === file.viewerViewedState) {
      return file
    }
    changed = true
    return { ...file, viewerViewedState }
  })
  return changed ? { ...details, files } : details
}

export function holdsViewed({ known }: PRViewedRequest, viewed: boolean): boolean {
  return (known === 'VIEWED') === viewed
}

/** One cache update however many files changed, so a folder click renders once. */
function showWrites(
  cacheKey: string,
  writes: PRViewedWrites,
  states: ReadonlyMap<string, GitHubPRFileViewedState>
): void {
  const entry = workItemDetailsCache.get(cacheKey)
  if (!entry || (entry.viewed && entry.viewed !== writes)) {
    return
  }
  writes.paths = new Set(writes.requests.keys())
  touchWorkItemDetailsCache(cacheKey, {
    ...entry,
    viewed: writes,
    details: entry.details && withViewedStates(entry.details, (file) => states.get(file.path))
  })
}

/** Shows `viewed` on the files at once and claims those GitHub still has to be told about. */
export function claimPRViewedWrites(
  cacheKey: string,
  paths: readonly string[],
  viewed: boolean
): PRViewedClaim | null {
  const entry = workItemDetailsCache.get(cacheKey)
  if (!entry?.details?.files) {
    return null
  }
  const writes: PRViewedWrites = entry.viewed ?? {
    requests: new Map(),
    landed: new Map(),
    paths: EMPTY_VIEWED_PATHS
  }
  const asked = new Set(paths)
  const requests = new Map<string, PRViewedRequest>()
  const states = new Map<string, GitHubPRFileViewedState>()
  for (const file of entry.details.files) {
    if (!asked.has(file.path) || isPRFileViewed(file) === viewed) {
      continue
    }
    states.set(file.path, viewed ? 'VIEWED' : 'UNVIEWED')
    const earlier = writes.requests.get(file.path)
    if (!earlier) {
      const known = file.viewerViewedState ?? 'UNVIEWED'
      const request: PRViewedRequest = { viewed, known, sent: false }
      writes.requests.set(file.path, request)
      requests.set(file.path, request)
      continue
    }
    earlier.viewed = viewed
    if (!earlier.sent && holdsViewed(earlier, viewed)) {
      // Not sent yet, so there is nothing to undo on GitHub.
      writes.requests.delete(file.path)
      states.set(file.path, earlier.known)
    }
  }
  showWrites(cacheKey, writes, states)
  return { cacheKey, writes, requests }
}

/** Ends these requests and shows what GitHub holds: the new mark, or the old one after a failure. */
function release({ cacheKey, writes, requests }: PRViewedClaim, paths: Iterable<string>): void {
  const states = new Map<string, GitHubPRFileViewedState>()
  for (const path of paths) {
    const request = requests.get(path)
    if (request && writes.requests.get(path) === request) {
      writes.requests.delete(path)
      states.set(path, request.known)
    }
  }
  if (states.size > 0) {
    showWrites(cacheKey, writes, states)
  }
}

/** Writes the claimed files a few at a time and settles once GitHub has answered for all of them. */
export async function sendPRViewedWrites(
  claim: PRViewedClaim,
  send: (path: string, viewed: boolean) => Promise<boolean>
): Promise<{ wrote: boolean; hostError?: unknown }> {
  const { writes, requests } = claim
  const outcome: { wrote: boolean; hostError?: unknown } = { wrote: false }
  await Promise.all(
    Array.from(requests, async ([path, request]) => {
      const freeSlot = await writeSlots.acquire(requests.size)
      try {
        // A later click only changes `request.viewed`, so write until GitHub holds that.
        while (writes.requests.get(path) === request && !holdsViewed(request, request.viewed)) {
          const { viewed } = request
          request.sent = true
          if (await send(path, viewed)) {
            outcome.wrote = true
            request.known = viewed ? 'VIEWED' : 'UNVIEWED'
            writes.landed.set(path, request.known)
          } else if (request.viewed === viewed) {
            break
          }
        }
      } catch (error) {
        // Why: a throw is the host not answering, so the files still waiting would only fail one by one.
        outcome.hostError ??= error
        release(
          claim,
          Array.from(requests.keys()).filter((waiting) => !requests.get(waiting)?.sent)
        )
      } finally {
        freeSlot()
        release(claim, [path])
      }
    })
  )
  return outcome
}

/** A read that crossed these writes can hold older marks: keep the ones clicked since it started. */
export function keepPRViewedWrites(
  details: GitHubWorkItemDetails,
  writes: PRViewedWrites | undefined
): GitHubWorkItemDetails {
  if (!writes || writes.requests.size + writes.landed.size === 0) {
    return details
  }
  return withViewedStates(details, (file) => {
    const known = writes.landed.get(file.path) ?? file.viewerViewedState
    const request = writes.requests.get(file.path)
    if (!request) {
      return known
    }
    // A read whose viewed states failed to load says nothing about this file.
    request.known = known ?? request.known
    return request.viewed ? 'VIEWED' : 'UNVIEWED'
  })
}
