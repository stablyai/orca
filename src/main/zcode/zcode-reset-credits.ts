// The GLM Coding Plan's quota rate-limit resets ("重置卡"): query the available card inventory and
// spend one against a window, on the same business API host the quota endpoint uses.
//
// Auth contract (mirrors the reference BigModelUsageQuotaProvider): `Authorization` carries the
// zcode JWT, `X-Bigmodel-Authorization` carries the coding-plan MaaS JWT of the active family
// (raw, no Bearer). Both live as plain keys in the v2 credential store Orca already reads.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { abortSignalWithTimeout } from '../lib/abort-signal-with-timeout'
import { readZcodeResetEnvelope } from './zcode-reset-response'
import { retireZcodeResetCreditConfirmations } from './zcode-reset-credit-scope'
import {
  decryptZcodeV2CredentialValue,
  localZcodeCredentialHost,
  type ZcodeCredentialHost
} from './zcode-v2-plan-credentials'
import {
  rememberZcodeResetOrigin,
  requireZcodeResetOrigin,
  zcodeResetOriginCandidates
} from './zcode-reset-origin-selection'

const RESET_BASE_PATH = '/api/v1/coding-plan/reset'
const MAX_CREDENTIAL_STORE_BYTES = 4 * 1024 * 1024

/** The shape ProviderRateLimits.rateLimitResetCredits carries on the wire. The week pool rides
 *  the optional fields — codex's single-flavor consumers read only the five-hour head fields. */
export type ZcodeResetCredits = {
  availableCount: number
  nextExpiresAt: number | null
  credits: { status: string; expiresAt: number; grantedAt: null }[]
  weekAvailableCount?: number
  weekNextExpiresAt?: number | null
}
const REQUEST_TIMEOUT_MS = 15_000

const resetStatusDataSchema = lazyZodSchema(() =>
  z.object({
    available_five_hour_resets: z
      .array(z.looseObject({ expire_at: z.number().finite().positive() }))
      .default([]),
    available_week_resets: z
      .array(z.looseObject({ expire_at: z.number().finite().positive() }))
      .default([])
  })
)

const resetAccountSchema = lazyZodSchema(() => z.looseObject({ id: z.string().trim().min(1) }))

const resetUseDataSchema = lazyZodSchema(() => z.looseObject({ used: z.literal(true) }))

const resetOpportunityDataSchema = lazyZodSchema(() =>
  z.union([
    z.looseObject({ granted: z.literal(true) }),
    z.looseObject({ granted: z.literal(false), next_try_at: z.number().int().positive() })
  ])
)

/** The server's eligibility verdict: granted (a card was issued into /status) or denied until
 *  `nextTryAt` (the server-side rate boundary — must be honored or every later call re-throttles). */
export type ZcodeResetOpportunity = { granted: true } | { granted: false; nextTryAt: number }

export class ZcodeResetOpportunityThrottledError extends Error {
  constructor(readonly nextTryAt: number | null) {
    super('zcode rate-limit reset opportunity request was throttled')
    this.name = 'ZcodeResetOpportunityThrottledError'
  }
}

export type ZcodeResetType = 'FIVE_HOUR' | 'WEEK'

function resetTimestamp(value: number): number {
  return value < 10_000_000_000 ? value * 1000 : value
}

export type ZcodeResetCredentialFacts = {
  /** Stable, irreversible identity of the exact credential pair used by the reset API. */
  accountId: string
  /** Candidate origins for the reset API, ordered from installation-specific to current Desktop. */
  origins: readonly string[]
  /** The zcode business JWT (`zcodejwttoken`), sent as `Authorization: Bearer <jwt>`. */
  zcodeJwt: string
  /** The active family's MaaS JWT, sent raw as `X-Bigmodel-Authorization`. */
  codingPlanJwt: string
}

/** Reads the reset auth material from the v2 credential store: the zcode business JWT plus the
 *  active family's MaaS JWT. Null when the store is absent or either JWT is missing. */
export async function readZcodeResetCredentialFacts(
  credentialStorePath: string,
  host: ZcodeCredentialHost = localZcodeCredentialHost()
): Promise<ZcodeResetCredentialFacts | null> {
  let parsed: unknown
  try {
    parsed = JSON.parse(
      (
        await readNodeFileWithinLimit(credentialStorePath, MAX_CREDENTIAL_STORE_BYTES, {
          regularFileOnly: true
        })
      ).buffer.toString('utf8')
    )
  } catch {
    return null
  }
  const store = z
    .looseObject({
      zcodejwttoken: z.string().optional(),
      'oauth:bigmodel:access_token': z.string().optional(),
      'oauth:zai:access_token': z.string().optional(),
      'oauth:bigmodel:user_info': z.string().optional(),
      'oauth:zai:user_info': z.string().optional(),
      'oauth:active_provider': z.string().optional()
    })
    .safeParse(parsed)
  if (!store.success) {
    return null
  }
  try {
    const activeProvider = store.data['oauth:active_provider']
      ? decryptZcodeV2CredentialValue(store.data['oauth:active_provider'], host).trim()
      : ''
    if (activeProvider !== 'zai' && activeProvider !== 'bigmodel') {
      return null
    }
    const family = activeProvider
    const rawCodingPlanJwt =
      family === 'zai'
        ? store.data['oauth:zai:access_token']
        : store.data['oauth:bigmodel:access_token']
    const rawUserInfo =
      family === 'zai' ? store.data['oauth:zai:user_info'] : store.data['oauth:bigmodel:user_info']
    if (!store.data.zcodejwttoken || !rawCodingPlanJwt || !rawUserInfo) {
      return null
    }
    const zcodeJwt = decryptZcodeV2CredentialValue(store.data.zcodejwttoken, host).trim()
    const codingPlanJwt = decryptZcodeV2CredentialValue(rawCodingPlanJwt, host).trim()
    const account = resetAccountSchema.safeParse(
      JSON.parse(decryptZcodeV2CredentialValue(rawUserInfo, host))
    )
    if (!zcodeJwt || !codingPlanJwt || !account.success) {
      return null
    }
    const origins = zcodeResetOriginCandidates(family, host.env)
    const accountId = createHash('sha256')
      .update(JSON.stringify([family, account.data.id]))
      .digest('base64url')
    return { accountId, origins, zcodeJwt, codingPlanJwt }
  } catch {
    return null
  }
}

export async function readZcodeResetAccountId(
  credentialStorePath: string,
  host?: ZcodeCredentialHost
): Promise<string | null> {
  return (await readZcodeResetCredentialFacts(credentialStorePath, host))?.accountId ?? null
}

function resetHeaders(facts: ZcodeResetCredentialFacts): Record<string, string> {
  return {
    Authorization: `Bearer ${facts.zcodeJwt}`,
    'X-Bigmodel-Authorization': facts.codingPlanJwt,
    'Bigmodel-Target-Type': 'PERSONAL',
    'content-type': 'application/json'
  }
}

/** The available rate-limit reset inventory: five-hour resets with their expiries. Null when the
 *  credential store or the endpoint cannot answer — presence-only, never a hard failure. */
export async function fetchZcodeResetCredits(options: {
  credentialStorePath: string
  host?: ZcodeCredentialHost
  accountId?: string
  signal?: AbortSignal
}): Promise<ZcodeResetCredits | null> {
  const facts = await readZcodeResetCredentialFacts(options.credentialStorePath, options.host)
  if (!facts || (options.accountId && options.accountId !== facts.accountId)) {
    return null
  }
  let data: z.infer<typeof resetStatusDataSchema> | null = null
  for (const origin of facts.origins) {
    let response: Response
    try {
      response = await fetch(`${origin}${RESET_BASE_PATH}/status`, {
        redirect: 'error',
        headers: resetHeaders(facts),
        signal: abortSignalWithTimeout(options.signal, REQUEST_TIMEOUT_MS)
      })
    } catch {
      continue
    }
    const envelope = await readZcodeResetEnvelope(response)
    if (!envelope) {
      continue
    }
    const parsed = resetStatusDataSchema.safeParse(envelope.data)
    if (!parsed.success) {
      continue
    }
    rememberZcodeResetOrigin(facts.accountId, origin)
    data = parsed.data
    break
  }
  if (!data) {
    return null
  }
  const cards = data.available_five_hour_resets
    .map((card) => ({ ...card, expire_at: resetTimestamp(card.expire_at) }))
    .sort((a, b) => a.expire_at - b.expire_at)
  const weekCards = data.available_week_resets
    .map((card) => ({ ...card, expire_at: resetTimestamp(card.expire_at) }))
    .sort((a, b) => a.expire_at - b.expire_at)
  return {
    availableCount: cards.length,
    nextExpiresAt: cards[0]?.expire_at ?? null,
    credits: cards.map((card) => ({
      status: 'available',
      expiresAt: card.expire_at,
      grantedAt: null
    })),
    ...(weekCards.length > 0
      ? { weekAvailableCount: weekCards.length, weekNextExpiresAt: weekCards[0].expire_at }
      : {})
  }
}

/** Runs the account-level eligibility check that makes the server issue new rate-limit resets. The
 *  reference client polls this while the quota UI is active; without it /status never grows. */
export async function requestZcodeResetOpportunity(options: {
  credentialStorePath: string
  idempotencyKey: string
  accountId?: string
  credentialHost?: ZcodeCredentialHost
  signal?: AbortSignal
}): Promise<ZcodeResetOpportunity> {
  const facts = await readZcodeResetCredentialFacts(
    options.credentialStorePath,
    options.credentialHost
  )
  if (!facts) {
    throw new Error('zcode rate-limit reset credentials are not configured')
  }
  if (options.accountId && options.accountId !== facts.accountId) {
    throw new Error('zcode reset-credit CLI account changed before opportunity request')
  }
  const idempotencyKey = options.idempotencyKey.trim()
  if (!idempotencyKey || idempotencyKey.length > 64) {
    throw new Error('zcode rate-limit reset idempotency key must be 1-64 chars')
  }
  let response: Response
  try {
    response = await fetch(
      `${requireZcodeResetOrigin(facts.accountId)}${RESET_BASE_PATH}/opportunity`,
      {
        method: 'POST',
        redirect: 'error',
        headers: resetHeaders(facts),
        body: JSON.stringify({ idempotency_key: idempotencyKey }),
        signal: abortSignalWithTimeout(options.signal, REQUEST_TIMEOUT_MS)
      }
    )
  } catch (error) {
    throw new Error(
      `zcode rate-limit reset opportunity failed: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (response.status === 429) {
    await cancelUnreadResponseBody(response)
    throw new ZcodeResetOpportunityThrottledError(null)
  }
  const envelope = await readZcodeResetEnvelope(response)
  if (!envelope) {
    throw new Error(`zcode rate-limit reset opportunity failed (${response.status})`)
  }
  const data = resetOpportunityDataSchema.safeParse(envelope.data)
  if (!data.success) {
    throw new Error('zcode rate-limit reset opportunity response was not understood')
  }
  if (data.data.granted === false) {
    return { granted: false, nextTryAt: data.data.next_try_at }
  }
  return { granted: true }
}

/** Spends one rate-limit reset of `resetType` on this account. `idempotencyKey` must be stable per
 *  attempt so a retry cannot spend two cards; the server answers `{used: true}` on success. */
export async function redeemZcodeResetCredit(options: {
  credentialStorePath: string
  resetType: ZcodeResetType
  idempotencyKey: string
  accountId?: string
  credentialHost?: ZcodeCredentialHost
  signal?: AbortSignal
}): Promise<{ used: true }> {
  const facts = await readZcodeResetCredentialFacts(
    options.credentialStorePath,
    options.credentialHost
  )
  if (!facts) {
    throw new Error('zcode rate-limit reset credentials are not configured')
  }
  if (options.accountId && options.accountId !== facts.accountId) {
    throw new Error('zcode reset-credit CLI account changed before redemption')
  }
  const idempotencyKey = options.idempotencyKey.trim()
  if (!idempotencyKey || idempotencyKey.length > 64) {
    throw new Error('zcode rate-limit reset idempotency key must be 1-64 chars')
  }
  let response: Response
  try {
    response = await fetch(`${requireZcodeResetOrigin(facts.accountId)}${RESET_BASE_PATH}/use`, {
      method: 'POST',
      redirect: 'error',
      headers: resetHeaders(facts),
      body: JSON.stringify({ idempotency_key: idempotencyKey, reset_type: options.resetType }),
      signal: abortSignalWithTimeout(options.signal, REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    throw new Error(
      `zcode rate-limit reset use failed: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  const envelope = await readZcodeResetEnvelope(response)
  if (!envelope) {
    throw new Error(`zcode rate-limit reset use failed (${response.status})`)
  }
  const data = resetUseDataSchema.safeParse(envelope.data)
  if (!data.success) {
    throw new Error('zcode rate-limit reset use was not confirmed')
  }
  retireZcodeResetCreditConfirmations()
  return { used: true }
}
