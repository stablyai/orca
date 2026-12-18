import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { getMainHttpClient } from '../../../network/http-client'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'
import { readCodebuddyCredentials, resolveCodebuddyBaseUrl } from './codebuddy-credentials'
import {
  codebuddyReading,
  mapCodebuddyEnterpriseReading,
  mapCodebuddyPersonalReading,
  parseCodebuddyEnterpriseUsage,
  parseCodebuddyEnvelope,
  parseCodebuddyPersonalSummary
} from './codebuddy-usage-mapping'

const API_TIMEOUT_MS = 10_000
const PERSONAL_SUMMARY_PATH = '/billing/meter/get-user-resource-summary'
const ENTERPRISE_USAGE_PATH = '/v2/billing/meter/get-enterprise-user-usage'

function expiredSessionMessage(): string {
  return 'CodeBuddy session expired — run codebuddy on the computer running Orca, then retry usage.'
}

function authHeaders(
  accessToken: string,
  uid: string,
  domain: string | null
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'X-User-Id': uid,
    // Requests without this are rejected as malformed ("请求不合法").
    'X-Product': 'SaaS',
    Accept: 'application/json'
  }
  if (domain) {
    headers['X-Domain'] = domain
  }
  return headers
}

async function postMeter(
  baseUrl: string,
  path: string,
  accessToken: string,
  uid: string,
  domain: string | null,
  signal?: AbortSignal
): Promise<{ status: number; ok: boolean; payload: unknown }> {
  const res = await getMainHttpClient().fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: authHeaders(accessToken, uid, domain),
    body: '',
    // A allowlisted host must never bounce the Authorization header to a foreign origin.
    redirect: 'error',
    signal: abortSignalWithTimeout(signal, API_TIMEOUT_MS)
  })
  try {
    // Business rejections ride non-200 statuses (a personal account gets 400 + code 10001),
    // so the body must be readable either way; a body we cannot parse stays null.
    const payload = (await res.json().catch(() => null)) as unknown
    return { status: res.status, ok: res.ok, payload }
  } finally {
    void res.body?.cancel().catch(() => {})
  }
}

function isUnauthorized(status: number): boolean {
  return status === 401 || status === 403
}

/**
 * Thrown messages can echo request material (undici prints the full Authorization value when a
 * header fails validation), so secrets and control characters never reach published state.
 */
function sanitizedRequestFailure(err: unknown, secrets: string[]): string {
  let message = err instanceof Error ? err.message : ''
  for (const secret of secrets) {
    if (secret) {
      message = message.split(secret).join('[removed]')
    }
  }
  message = message
    // oxlint-disable-next-line no-control-regex -- stripping control characters is the point.
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 200)
  return message || 'CodeBuddy usage request failed'
}

/** Only the explicit empty-enterprise-id business code proves a personal account; message text alone can name other failures. */
function provesPersonalAccount(rejection: { code: number }): boolean {
  return rejection.code === 10001
}

/** Never renews or rewrites the CLI's login; an expired token surfaces as a re-login state instead. */
export async function fetchCodebuddyRateLimits(options?: {
  authDir?: string
  signal?: AbortSignal
}): Promise<ProviderRateLimits> {
  const read = await readCodebuddyCredentials(options?.authDir)
  if (read.status === 'missing') {
    return codebuddyReading('unavailable', 'Not signed in to CodeBuddy')
  }
  // Every reading carries the digest of the exact credential file version it used, so a
  // rejection can be pinned to that version even when the CLI rewrites the file mid-request.
  const withDigest = (metadata: ProviderRateLimits['usageMetadata']) => ({
    ...metadata,
    credentialFingerprint: read.digest
  })
  if (read.status === 'error') {
    return codebuddyReading('error', read.error, withDigest({ authProvenance: 'host' }))
  }
  const { accessToken, uid, domain, expiresAt, refreshExpiresAt } = read.credentials
  if (refreshExpiresAt !== null && refreshExpiresAt <= Date.now()) {
    // The CLI cannot renew this login either; only a fresh `codebuddy` sign-in recovers it.
    return codebuddyReading(
      'error',
      expiredSessionMessage(),
      withDigest({
        failureKind: 'stale-token',
        source: 'oauth',
        authProvenance: 'host'
      })
    )
  }
  if (expiresAt !== null && expiresAt <= Date.now()) {
    // Let the CLI refresh on its next use; never renew here or its refreshToken would be invalidated.
    return codebuddyReading(
      'error',
      expiredSessionMessage(),
      withDigest({
        failureKind: 'delegated-refresh-required',
        source: 'oauth',
        authProvenance: 'host'
      })
    )
  }
  const baseUrl = resolveCodebuddyBaseUrl(domain)
  if (!baseUrl) {
    return codebuddyReading(
      'error',
      'Unrecognized CodeBuddy site — usage was not queried',
      withDigest({ authProvenance: 'host' })
    )
  }

  try {
    const summary = await postMeter(
      baseUrl,
      PERSONAL_SUMMARY_PATH,
      accessToken,
      uid,
      domain,
      options?.signal
    )
    if (isUnauthorized(summary.status)) {
      return codebuddyReading(
        'error',
        expiredSessionMessage(),
        withDigest({
          failureKind: 'stale-token',
          source: 'oauth',
          authProvenance: 'host'
        })
      )
    }
    if (!summary.ok) {
      return codebuddyReading('error', `CodeBuddy usage request failed (HTTP ${summary.status})`, {
        authProvenance: 'host'
      })
    }
    const envelope = parseCodebuddyEnvelope(summary.payload)
    if (envelope.kind === 'unparseable') {
      return codebuddyReading('error', 'CodeBuddy usage response was not valid JSON', {
        failureKind: 'parse',
        authProvenance: 'host'
      })
    }
    if (envelope.kind === 'rejected') {
      // The backend message is already user-readable and localized server-side.
      return codebuddyReading('error', envelope.message, withDigest({ authProvenance: 'host' }))
    }
    const credits = parseCodebuddyPersonalSummary(envelope.data)
    if (credits.hasCreditData) {
      return mapCodebuddyPersonalReading(credits, withDigest({ authProvenance: 'host' }))
    }
    // Enterprise accounts answer the personal summary with an empty package list; ask the enterprise meter.
    const enterprise = await postMeter(
      baseUrl,
      ENTERPRISE_USAGE_PATH,
      accessToken,
      uid,
      domain,
      options?.signal
    )
    if (isUnauthorized(enterprise.status)) {
      return codebuddyReading(
        'error',
        expiredSessionMessage(),
        withDigest({
          failureKind: 'stale-token',
          source: 'oauth',
          authProvenance: 'host'
        })
      )
    }
    // Business rejections arrive on non-200 statuses (a personal account gets 400 + code 10001),
    // so classify the envelope before judging the HTTP status.
    const enterpriseEnvelope = parseCodebuddyEnvelope(enterprise.payload)
    if (enterpriseEnvelope.kind === 'rejected' && provesPersonalAccount(enterpriseEnvelope)) {
      // Zero is the honest balance only when the backend proves there is no enterprise pool.
      return mapCodebuddyPersonalReading(credits, withDigest({ authProvenance: 'host' }))
    }
    if (!enterprise.ok) {
      // A meter outage (500/429/404) must never masquerade as an exhausted balance.
      return codebuddyReading(
        'error',
        `CodeBuddy usage request failed (HTTP ${enterprise.status})`,
        {
          authProvenance: 'host'
        }
      )
    }
    if (enterpriseEnvelope.kind === 'ok') {
      const enterpriseCredits = parseCodebuddyEnterpriseUsage(enterpriseEnvelope.data)
      if (!enterpriseCredits) {
        return codebuddyReading(
          'error',
          'CodeBuddy did not report enterprise usage fields',
          withDigest({
            failureKind: 'parse',
            authProvenance: 'host'
          })
        )
      }
      return mapCodebuddyEnterpriseReading(
        enterpriseCredits,
        withDigest({ authProvenance: 'host' })
      )
    }
    return codebuddyReading(
      'error',
      enterpriseEnvelope.kind === 'rejected'
        ? enterpriseEnvelope.message
        : 'CodeBuddy usage response was not valid JSON',
      enterpriseEnvelope.kind === 'rejected'
        ? withDigest({ authProvenance: 'host' })
        : withDigest({ failureKind: 'parse', authProvenance: 'host' })
    )
  } catch (err) {
    return codebuddyReading(
      'error',
      sanitizedRequestFailure(err, [accessToken, uid]),
      withDigest({
        failureKind: classifyThrownUsageRequestError(err),
        authProvenance: 'host'
      })
    )
  }
}
