import type { UsageRateLimitFailureKind } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

// reqwest wraps proxy/DNS/TCP/TLS failures in these phrases; HTTP-status failures use different text.
const CODEX_TRANSPORT_FAILURE_PATTERN =
  /\berror sending request\b|\brequest or response body error\b/i

export function classifyCodexRpcErrorFailureKind(
  message: string
): UsageRateLimitFailureKind | undefined {
  return CODEX_TRANSPORT_FAILURE_PATTERN.test(message) ? 'network' : undefined
}

/** What a probe proved about reaching the provider; `none` proves the usage request was never sent. */
export type CodexProbeContact = 'ok' | 'refused' | 'unknown' | 'none'

// Codex app-server's reply when the usage endpoint refused its token.
const UPSTREAM_USAGE_401 = /^failed to fetch codex rate limits: GET \S+ failed: 401\b/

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
    if (UPSTREAM_USAGE_401.test(response.message)) {
      return 'refused'
    }
    if (classifyCodexRpcErrorFailureKind(response.message) === 'network') {
      return 'none'
    }
  }
  return 'unknown'
}
