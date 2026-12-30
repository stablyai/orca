import type { UsageRateLimitFailureKind } from '#shared/agent-usage/rate-limits/rate-limit-types'

// reqwest wraps proxy/DNS/TCP/TLS failures in these phrases; HTTP-status failures use different text.
const CODEX_TRANSPORT_FAILURE_PATTERN =
  /\berror sending request\b|\brequest or response body error\b/i

export function classifyCodexRpcErrorFailureKind(
  message: string
): UsageRateLimitFailureKind | undefined {
  return CODEX_TRANSPORT_FAILURE_PATTERN.test(message) ? 'network' : undefined
}

/**
 * What a probe proved about reaching the provider; `none` proves the usage request was never sent,
 * and `unavailable` is a provider 429 or 5xx that says nothing about the login.
 */
export type CodexProbeContact = 'ok' | 'refused' | 'unavailable' | 'unknown' | 'none'

// Codex app-server's reply when the usage endpoint answered with an error status.
const UPSTREAM_USAGE_STATUS = /^failed to fetch codex rate limits: GET \S+ failed: (\d{3})\b/

/** Failures before the usage request was written, and transport failures, never reached the provider. */
export function classifyCodexProbeContact(
  response: { kind: string; message?: string },
  requestSent: boolean
): CodexProbeContact {
  if (response.kind === 'ok') {
    return 'ok'
  }
  if (!requestSent) {
    return 'none'
  }
  if (response.kind === 'rpc-error' && response.message !== undefined) {
    const status = Number(UPSTREAM_USAGE_STATUS.exec(response.message)?.[1])
    if (status === 401 || status === 403) {
      return 'refused'
    }
    if (status === 429 || status >= 500) {
      return 'unavailable'
    }
    if (classifyCodexRpcErrorFailureKind(response.message) === 'network') {
      return 'none'
    }
  }
  return 'unknown'
}
