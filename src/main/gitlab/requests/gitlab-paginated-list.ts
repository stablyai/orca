import { isDeadlineAbortError } from '../../git/command-runner/process-capture/abort-error'
import { glabApiWithHeaders } from './glab-request-admission'
import { glabHostnameArgs, glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import { parseGlabJsonList } from './glab-api-response'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import type { ProjectRef } from '../projects/project-ref-parser'

// GitLab caps per_page at 100.
const PAGE_SIZE = 100
// Bound guessed pages when a proxy strips, garbles or stalls next-page headers.
const MAX_PROBED_PAGES = 50

/**
 * `maxPages`: fail when more pages remain unless `allowPartial` is set.
 * `allowPartial` / `maxItems` / `deadline` (epoch ms): stop and keep the rows read so far, for
 * bounded picker choices that must finish before their caller gives up.
 */
type PageOptions = {
  maxPages?: number
  maxItems?: number
  deadline?: number
  allowPartial?: boolean
}

/** A page after the first failed, so the rows read so far are not the whole list. */
export class GitLabIncompletePaginationError extends Error {}

// Older glab lacks NDJSON output and --jq; parse each API page separately.
export async function fetchAllGitLabPages<T>(
  repoPath: string,
  projectRef: ProjectRef,
  endpoint: string,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions,
  signal?: AbortSignal,
  options?: PageOptions
): Promise<T[]> {
  const items: T[] = []
  await consumeGitLabPages<T>(
    repoPath,
    projectRef,
    endpoint,
    connectionId,
    localGitOptions,
    (page) => {
      items.push(...page)
    },
    signal,
    options
  )
  return items
}

/** Consume and release each raw page before requesting the next one. */
export async function consumeGitLabPages<T>(
  repoPath: string,
  projectRef: ProjectRef,
  endpoint: string,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions,
  consume: (page: T[]) => void,
  signal?: AbortSignal,
  options?: PageOptions
): Promise<void> {
  const maxPages = options?.maxPages
  const maxItems = options?.maxItems
  const deadline = options?.deadline
  const allowPartial = options?.allowPartial === true
  let probedPages = 0
  let consumedItems = 0
  let page: number | undefined = 1
  while (page !== undefined) {
    if (signal?.aborted) {
      if (allowPartial && page > 1) {
        break
      }
      signal.throwIfAborted()
    }
    let remainingMs: number | undefined
    if (deadline !== undefined) {
      remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        if (allowPartial && page > 1) {
          break
        }
        throw new Error('Timed out reading GitLab list.')
      }
    }
    let pageItems: T[]
    let nextPageHeader: string | undefined
    try {
      const execOptions = glabProjectExecOptions(
        repoPath,
        projectRef,
        connectionId,
        localGitOptions
      )
      const { body, headers } = await glabApiWithHeaders(
        [
          ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
          `${endpoint}${endpoint.includes('?') ? '&' : '?'}per_page=${PAGE_SIZE}&page=${page}`
        ],
        remainingMs !== undefined
          ? {
              ...execOptions,
              // The signal also ends retries and backoff, which a per-attempt timeout doesn't.
              signal,
              timeout: Math.max(1, remainingMs)
            }
          : execOptions
      )
      pageItems = parseGlabJsonList<T>(body)
      nextPageHeader = headers['x-next-page']
    } catch (error) {
      if (allowPartial && page > 1 && isDeadlineAbortError(signal, deadline, error)) {
        break
      }
      // A prefix must not pass for the full list; callers keep what they last showed.
      if (page > 1) {
        throw new GitLabIncompletePaginationError(`GitLab list incomplete after page ${page - 1}`, {
          cause: error
        })
      }
      throw error
    }
    if (maxItems !== undefined) {
      const remainingItems = maxItems - consumedItems
      if (remainingItems <= 0) {
        break
      }
      if (pageItems.length > remainingItems) {
        pageItems = pageItems.slice(0, remainingItems)
      }
    }
    consume(pageItems)
    consumedItems += pageItems.length
    if (
      (maxItems !== undefined && consumedItems >= maxItems) ||
      (allowPartial &&
        ((maxPages !== undefined && page >= maxPages) ||
          (deadline !== undefined && Date.now() >= deadline)))
    ) {
      break
    }
    // Follow only a header naming the next page after a non-empty one; a skip would hide rows.
    const hasNextPageHeader = pageItems.length > 0 && nextPageHeader?.trim() === String(page + 1)
    const shouldProbeNextPage =
      !hasNextPageHeader && nextPageHeader !== '' && pageItems.length >= PAGE_SIZE
    if (!hasNextPageHeader && !shouldProbeNextPage) {
      page = undefined
    } else if (maxPages !== undefined && page >= maxPages) {
      throw new GitLabIncompletePaginationError(`GitLab list exceeded ${maxPages} pages`)
    } else if (hasNextPageHeader) {
      page += 1
    } else if (probedPages >= MAX_PROBED_PAGES) {
      throw new GitLabIncompletePaginationError(
        `GitLab list still full after ${page} guessed pages`
      )
    } else {
      probedPages += 1
      page += 1
    }
  }
}
