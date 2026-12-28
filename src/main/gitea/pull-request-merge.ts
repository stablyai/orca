import type {
  GiteaMergeMethod,
  GiteaMergePrResult
} from '#shared/source-control/gitea/gitea-pr-types'
import { GiteaRequestError, requestJsonAtBase } from './api-request'
import { getGiteaAuthConfig, giteaAuthHeadersForBaseUrl } from './auth-config'
import { invalidateGiteaPullRequestScanForRepo } from './client'
import { trimmedGiteaText, type RawGiteaPullRequest } from './pull-request-summary'
import { resolveGiteaPrRepo, type GiteaLocalGitOptions } from './pull-request-read'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { mainSessionFetch } from '../network/main-session-fetch'

const MERGE_TIMEOUT_MS = 60_000

export type GiteaMergePullRequestArgs = {
  repoPath: string
  connectionId?: string | null
  localGitOptions?: GiteaLocalGitOptions
  number: number
  method?: GiteaMergeMethod | null
  /** The head the phone reviewed; the merge is refused when the PR moved past it. */
  expectedHeadSha?: string | null
  title?: string | null
  message?: string | null
}

function refused(
  code: Extract<GiteaMergePrResult, { ok: false }>['code'],
  error: string
): GiteaMergePrResult {
  return { ok: false, code, error }
}

/** Gitea answers a refused merge with a status and a sentence; both are kept so the phone can explain. */
export function giteaMergeRefusal(
  status: number | null,
  detail: string | null
): GiteaMergePrResult {
  const reason = detail ? ` Gitea: ${detail}` : ''
  switch (status) {
    case 401:
    case 403:
      return refused('forbidden', `You are not allowed to merge this pull request.${reason}`)
    case 404:
      return refused('not_found', `The pull request does not exist, or you cannot see it.${reason}`)
    case 405:
    case 409:
      return refused(
        'not_mergeable',
        `The pull request cannot be merged right now: it may conflict, fail its checks, or already be merged.${reason}`
      )
    case 422:
      return refused('rejected', `Gitea rejected the merge.${reason}`)
    case null:
    default:
      return refused('unknown', `Merge failed${status ? ` (HTTP ${status})` : ''}.${reason}`)
  }
}

async function readErrorDetail(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json()
    const message =
      typeof body === 'object' && body !== null && 'message' in body ? body.message : null
    return typeof message === 'string' ? trimmedGiteaText(message) : null
  } catch {
    return null
  }
}

export async function mergeGiteaPullRequest(
  args: GiteaMergePullRequestArgs
): Promise<GiteaMergePrResult> {
  const resolved = await resolveGiteaPrRepo(args.repoPath, args.connectionId, args.localGitOptions)
  if (!resolved) {
    return refused('not_found', 'Merging a pull request requires a Gitea remote.')
  }
  const expectedHeadSha = trimmedGiteaText(args.expectedHeadSha)?.toLowerCase() ?? null
  const pullsPath = `/repos/${resolved.repoPath}/pulls/${encodeURIComponent(String(args.number))}`
  const title = trimmedGiteaText(args.title)
  const message = trimmedGiteaText(args.message)
  const body = {
    Do: args.method ?? 'merge',
    // Newer servers fence the merge themselves; older ones ignore the field, so the check above stands.
    ...(expectedHeadSha ? { head_commit_id: expectedHeadSha } : {}),
    ...(title ? { merge_title_field: title } : {}),
    ...(message ? { merge_message_field: message } : {})
  }
  try {
    if (expectedHeadSha) {
      const current = await requestJsonAtBase<RawGiteaPullRequest>(
        resolved.apiBase,
        pullsPath,
        { allowNotFound: true },
        true
      )
      if (!current) {
        return refused('not_found', 'The pull request does not exist, or you cannot see it.')
      }
      const head = trimmedGiteaText(current.head?.sha)?.toLowerCase()
      if (head && head !== expectedHeadSha) {
        return refused(
          'head_moved',
          'The pull request received new commits. Refresh, then merge again.'
        )
      }
    }
    const response = await mainSessionFetch(
      `${resolved.apiBase.replace(/\/+$/, '')}${pullsPath}/merge`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...giteaAuthHeadersForBaseUrl(resolved.apiBase, await getGiteaAuthConfig())
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(MERGE_TIMEOUT_MS)
      }
    )
    if (!response.ok) {
      return giteaMergeRefusal(response.status, await readErrorDetail(response))
    }
    await cancelUnreadResponseBody(response)
    await invalidateGiteaPullRequestScanForRepo(resolved.repo)
    // Gitea answers 200 with an empty body; the PR's page is where the result shows.
    const merged = await requestJsonAtBase<RawGiteaPullRequest>(
      resolved.apiBase,
      pullsPath,
      {},
      false
    )
    return {
      ok: true,
      merged: merged ? merged.merged === true : null,
      url: merged?.html_url ?? null
    }
  } catch (error) {
    if (error instanceof GiteaRequestError) {
      return giteaMergeRefusal(error.status, null)
    }
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    return refused(
      'unknown',
      timedOut
        ? 'The merge request timed out, so its result is unconfirmed. Refresh to see the pull request state.'
        : `Merge failed: ${error instanceof Error ? error.message : 'network error'}`
    )
  }
}
