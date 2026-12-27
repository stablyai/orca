import type { ClassifiedError } from '../../../shared/errors/classified-error'
import { classifiedCodeHostError as classified } from '../../../shared/source-control/code-host-failure-copy'
import { errorMessage } from '../../../shared/errors/error-message'
import { GlabNonListResponseError } from './glab-api-response'

export function classifyGlabError(stderr: string): ClassifiedError {
  const s = stderr.toLowerCase()
  const trimmed = stderr.trim()
  if (isRejectedGlabToken(stderr)) {
    return classified('permission_denied', 'gitlab.issuePermissionDenied')
  }
  if (s.includes('http 403') || s.includes('forbidden') || s.includes('insufficient_scope')) {
    return classified('permission_denied', 'gitlab.issuePermissionDenied')
  }
  if (s.includes('http 404') || s.includes('project not found')) {
    return classified('not_found', 'issueNotFound')
  }
  if (s.includes('http 422') || s.includes('unprocessable')) {
    return classified('validation_error', 'invalidUpdate', trimmed)
  }
  // `429 Too Many Requests` is the body glab prints with exit 0; a bare 429 may be a port.
  if (s.includes('rate limit') || s.includes('http 429') || /\b429 too many requests\b/.test(s)) {
    return classified('rate_limited', 'gitlab.rateLimited')
  }
  if (
    s.includes('timeout') ||
    s.includes('no such host') ||
    s.includes('network') ||
    s.includes('could not resolve host')
  ) {
    return classified('network_error', 'networkError')
  }
  return classified('unknown', 'issueUpdateFailed', trimmed)
}

type ListedItems = 'issues' | 'merge requests' | 'todos'

// A bare "401" would also match a port or host in the request URL of a network failure.
const REJECTED_TOKEN = /http 401\b|\b401 unauthorized\b|invalid_token|token is expired/

export function isRejectedGlabToken(message: string): boolean {
  return REJECTED_TOKEN.test(message.toLowerCase())
}

/** glab has no usable sign-in here: a rejected token, or none at all. */
export function isGlabSignedOutFailure(err: unknown): boolean {
  const message = errorMessage(err)
  return isRejectedGlabToken(message) || /not logged|not authenticated|no token/i.test(message)
}

const REJECTED_TOKEN_MESSAGE =
  'GitLab rejected the request (HTTP 401). Your glab token may be expired, revoked or missing; run `glab auth login` or update GITLAB_TOKEN.'

// Reuse classification with read-specific copy for listing banners.
function classifyListError(stderr: string, items: ListedItems): ClassifiedError {
  // Checked first: the 401 line can carry a URL whose host or path says "network" or "forbidden".
  if (isRejectedGlabToken(stderr)) {
    return { type: 'permission_denied', message: REJECTED_TOKEN_MESSAGE }
  }
  const c = classifyGlabError(stderr)
  const trimmed = stderr.trim()
  const readMessages: Record<ClassifiedError['type'], string> = {
    permission_denied: `You don't have permission to read ${items} for this project. Check your GitLab token scopes.`,
    not_found: 'Project not found.',
    issues_disabled: 'Issues are disabled on this project.',
    validation_error: `Invalid request — ${trimmed}`,
    rate_limited: 'GitLab rate limit hit. Try again in a few minutes.',
    network_error: 'Network error — check your connection.',
    unknown: `Failed to load ${items}: ${trimmed}`
  }
  return { type: c.type, message: readMessages[c.type] }
}

// Opaque content is not diagnostic; a title mentioning network timeout must not replace its body.
export function classifyListFetchError(
  err: unknown,
  items: ListedItems = 'issues'
): ClassifiedError {
  if (err instanceof GlabNonListResponseError) {
    return { type: 'unknown', message: `Failed to load ${items}: ${err.message}` }
  }
  return classifyListError(errorMessage(err), items)
}

// Job-trace errors need Checks copy rather than issue-edit wording.
export function classifyJobLogError(stderr: string): ClassifiedError {
  const c = classifyGlabError(stderr)
  const trimmed = stderr.trim()
  switch (c.type) {
    case 'permission_denied':
      return classified(c.type, 'gitlab.jobLogPermissionDenied')
    // A missing log is already reported as an empty log, so a 404 that reaches here
    // means the project itself is gone or invisible to this token.
    case 'not_found':
      return classified(c.type, 'gitlab.jobProjectNotFound')
    case 'validation_error':
      return classified(c.type, 'invalidRequest', trimmed)
    case 'issues_disabled':
    case 'unknown':
      return classified(c.type, 'gitlab.jobLogFailed', trimmed)
    case 'rate_limited':
    case 'network_error':
      return c
  }
}

/** Missing/erased traces return empty logs, including ambiguous job 404s; explicit project failures remain errors. */
export function isMissingJobLogError(stderr: string): boolean {
  return classifyGlabError(stderr).type === 'not_found' && !/project\s+not\s+found/i.test(stderr)
}

function glabHttpStatus(message: string): string | undefined {
  return /HTTP\s+(\d{3})/i.exec(message)?.[1]
}

function isRejectedQueryStatus(status: string): boolean {
  return status === '400' || status === '422'
}

/** Older servers reject these optimizations; ordinary permission/transport errors are not capabilities. */
export function isUnsupportedReviewListFilter(message: string, state: string): boolean {
  const status = glabHttpStatus(message)
  if (status && !isRejectedQueryStatus(status)) {
    return false
  }
  return (
    /source_project_id[^\n]*(?:unsupported|unknown|unrecognized|not permitted|not allowed|invalid)/i.test(
      message
    ) ||
    (state === 'locked' &&
      /\bstate\b[^\n]*(?:does not have a valid value|invalid|unsupported|not (?:an? )?allowed)/i.test(
        message
      ))
  )
}

/** glab writes the HTTP status only to stderr; the per_page reason may sit in the JSON body on stdout. */
export function isRejectedPerPage(stderr: string, stdout: string): boolean {
  const status = glabHttpStatus(stderr)
  return (
    status !== undefined &&
    isRejectedQueryStatus(status) &&
    /per_page/i.test(`${stderr}\n${stdout}`)
  )
}

/** Only 500: 502/503/504 are gateway or outage replies, not a fault of the requested page. */
export function isGlabInternalServerError(stderr: string): boolean {
  return glabHttpStatus(stderr) === '500'
}
