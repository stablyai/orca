import type { GitHubRateLimitBucket } from '../../../shared/github/api/rate-limit-types'
import type { RateLimitBucketKind } from './rate-limit-windows'

export type GitHubRestResponse = {
  status: number
  etag?: string
  mediaType?: string
  rateLimit?: GitHubRateLimitBucket & { bucket: RateLimitBucketKind }
  body: string
}

function parseRateLimit(headers: string): GitHubRestResponse['rateLimit'] {
  const bucket = /^x-ratelimit-resource:[ \t]*(core|graphql|search)[ \t]*$/im.exec(headers)?.[1]
  const [limit, remaining, resetAt] = ['limit', 'remaining', 'reset'].map((name) =>
    Number(new RegExp(`^x-ratelimit-${name}:[ \\t]*(\\d+)`, 'im').exec(headers)?.[1] ?? Number.NaN)
  )
  return (bucket === 'core' || bucket === 'graphql' || bucket === 'search') &&
    [limit, remaining, resetAt].every(Number.isFinite)
    ? { bucket, limit, remaining, resetAt }
    : undefined
}

/** Splits `gh api --include` output; null when the HTTP headers are missing. */
export function parseGitHubRestResponse(stdout: string): GitHubRestResponse | null {
  const separator = /\r?\n\r?\n/.exec(stdout)
  const status = /^HTTP\/\d+(?:\.\d+)? (\d{3})(?:[^\r\n]*)\r?\n/.exec(stdout)
  if (!separator || !status) {
    return null
  }
  const headers = stdout.slice(0, separator.index)
  return {
    status: Number(status[1]),
    etag: /^etag:[ \t]*([^\r\n]+)/im.exec(headers)?.[1].trim(),
    mediaType: /^content-type:[ \t]*([^\s;]+)/im.exec(headers)?.[1].toLowerCase(),
    rateLimit: parseRateLimit(headers),
    body: stdout.slice(separator.index + separator[0].length)
  }
}
