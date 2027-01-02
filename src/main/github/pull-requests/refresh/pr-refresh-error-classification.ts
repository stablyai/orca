import type { PRRefreshErrorType } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import { classifyGitHubUnavailable } from '#shared/github/api/api-availability'
import { errorMessage } from '#shared/errors/error-message'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'

// Secondary limits may mention abuse or Retry-After without the phrase rate limit.
const RATE_LIMIT_PHRASES = [
  'http 429',
  '429 too many requests',
  'secondary rate limit',
  'abuse detection',
  'abuse-rate-limits',
  'you have triggered an abuse',
  'api rate limit exceeded',
  'rate limit'
]

const REPO_UNAVAILABLE_PHRASES = ['http 404', 'could not resolve to a repository']

const NETWORK_ERROR_CODES = new Set([
  'etimedout',
  'econnreset',
  'econnrefused',
  'enotfound',
  'eai_again',
  'enetunreach',
  'enetdown'
])

// Full phrases: a repository named network-* is not a network failure.
const NETWORK_PHRASES = [
  'etimedout',
  'econnreset',
  'econnrefused',
  'enotfound',
  'eai_again',
  'timed out',
  'timeout',
  'could not resolve host',
  'no such host',
  'network is unreachable',
  'network is down',
  'network error',
  'connection refused',
  'connection reset'
]

const MISSING_GH_PHRASES = [
  'spawn gh enoent',
  'gh: command not found',
  // dash (`sh: 1: gh: not found`) and BusyBox sh word it this way.
  'gh: not found',
  "'gh' is not recognized"
]

// Full auth phrases avoid matching author/authored.
const AUTH_PHRASES = [
  'http 401',
  'unauthorized',
  'authorization',
  'authentication',
  'bad credentials',
  'gh auth'
]

function includesAny(text: string, phrases: readonly string[]): boolean {
  return phrases.some((phrase) => text.includes(phrase))
}

/** The structured code a failed launch or socket carries, in lower case. */
function errorCode(err: unknown): string {
  return err && typeof err === 'object' && 'code' in err
    ? String((err as { code?: unknown }).code ?? '').toLowerCase()
    : ''
}

/** Classify runner failures before UI rendering; rate-limit 403s precede permissions, and repo 404s precede network heuristics. */
export function classifyPRRefreshError(err: unknown): PRRefreshErrorType {
  // Runner diagnostics may live only on stdout/stderr; retain structured spawn codes too.
  const { stderr, stdout } = extractExecError(err)
  const message = errorMessage(err)
  const lower = `${message}\n${stderr}\n${stdout}`.toLowerCase()
  const code = errorCode(err)
  const isHttp403 = lower.includes('http 403')

  if (includesAny(lower, RATE_LIMIT_PHRASES) || (isHttp403 && lower.includes('retry-after'))) {
    return 'rate_limited'
  }
  // Match repository failures before incidental connectivity wording.
  if (includesAny(lower, REPO_UNAVAILABLE_PHRASES)) {
    return 'repo_unavailable'
  }
  const unavailable = classifyGitHubUnavailable(lower)
  if (unavailable) {
    return unavailable
  }
  if (NETWORK_ERROR_CODES.has(code) || includesAny(lower, NETWORK_PHRASES)) {
    return 'network'
  }
  if (isHttp403 || lower.includes('resource not accessible')) {
    return 'permission'
  }
  // Prefer structured launch codes so paths containing gh cannot imply a missing executable.
  if (code === 'enoent' || includesAny(lower, MISSING_GH_PHRASES)) {
    return 'gh_unavailable'
  }
  if (includesAny(lower, AUTH_PHRASES) || /\b(login|credentials?)\b/i.test(lower)) {
    return 'auth'
  }
  return 'unknown'
}

export function safePRRefreshErrorMessage(errorType: PRRefreshErrorType): string {
  switch (errorType) {
    case 'rate_limited':
      return 'GitHub rate limit is low. Try again after the limit resets.'
    case 'auth':
      return 'GitHub authentication is unavailable. Check your gh login.'
    case 'network':
      return 'GitHub is unreachable right now. Check your network and try again.'
    case 'server_error':
      return "GitHub's API is temporarily unavailable (server error). This is a GitHub-side issue."
    case 'permission':
      return 'GitHub did not allow access to this pull request.'
    case 'repo_unavailable':
      return 'The GitHub repository is unavailable or cannot be resolved.'
    case 'gh_unavailable':
      return 'GitHub CLI is unavailable.'
    case 'unknown':
      return 'GitHub pull request refresh failed.'
  }
}
