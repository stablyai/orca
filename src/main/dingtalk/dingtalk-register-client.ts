// DingTalk scan-to-create registration (device-code flow): init -> begin -> poll at oapi.dingtalk.com.
// Same endpoints and transient-retry window as dingtalk-openclaw-connector and dsh-dingtalk. Scanning
// creates an in-org internal app + Claw robot and returns only its client id and secret.
import { DINGTALK_OAPI_BASE_URL } from '../../shared/connector-bot-dingtalk-contract'
import { mainSessionFetch } from '../network/main-session-fetch'
import { asDingTalkRecord, asDingTalkString } from './dingtalk-http'

// DingTalk attributes registrations by source; Orca's own value until an official one is assigned.
const DEFAULT_SOURCE = 'ORCA'
const DEFAULT_INTERVAL_SEC = 5
const DEFAULT_EXPIRES_IN_SEC = 7_200
const TRANSIENT_WINDOW_MS = 2 * 60_000
const TIMEOUT_MS = 15_000

export type DingTalkRegistrationSession = {
  deviceCode: string
  verificationUriComplete: string
  intervalSec: number
  expiresAt: number
  /** When polls started failing; transient errors are tolerated for two minutes. */
  failingSince?: number
}

export type DingTalkRegistrationPollResult =
  | { status: 'pending'; nextIntervalSec: number }
  | { status: 'completed'; clientId: string; clientSecret: string }
  | { status: 'expired' }
  | { status: 'denied'; message?: string }
  | { status: 'error'; error: string }

export type DingTalkRegisterOptions = {
  baseUrl?: string
  fetchImpl?: typeof fetch
  now?: () => number
  source?: string
}

export function dingtalkRegistrationSource(): string {
  return process.env.ORCA_DINGTALK_REGISTRATION_SOURCE?.trim() || DEFAULT_SOURCE
}

async function post(
  path: string,
  body: Record<string, unknown>,
  options?: DingTalkRegisterOptions
): Promise<Record<string, unknown>> {
  const base = (options?.baseUrl ?? DINGTALK_OAPI_BASE_URL).replace(/\/+$/, '')
  const res = await (options?.fetchImpl ?? mainSessionFetch)(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  if (!res.ok) {
    void res.body?.cancel().catch(() => undefined)
    throw new Error(`registration_http_${res.status}`)
  }
  const parsed = asDingTalkRecord(await res.json())
  if (!parsed || parsed.errcode !== 0) {
    throw new Error(`registration_errcode_${String(parsed?.errcode ?? 'none')}`)
  }
  return parsed
}

const positive = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback

export async function beginDingTalkRegistration(
  options?: DingTalkRegisterOptions
): Promise<DingTalkRegistrationSession> {
  const source = options?.source ?? dingtalkRegistrationSource()
  const init = await post('/app/registration/init', { source }, options)
  const nonce = asDingTalkString(init.nonce)
  if (!nonce) {
    throw new Error('registration_missing_nonce')
  }
  const begin = await post('/app/registration/begin', { nonce }, options)
  const deviceCode = asDingTalkString(begin.device_code)
  const uri = asDingTalkString(begin.verification_uri_complete)
  if (!deviceCode || !uri) {
    throw new Error('registration_missing_device_code')
  }
  const url = new URL(uri)
  url.searchParams.set('source', source)
  const now = (options?.now ?? Date.now)()
  return {
    deviceCode,
    verificationUriComplete: url.toString(),
    intervalSec: Math.max(2, positive(begin.interval, DEFAULT_INTERVAL_SEC)),
    expiresAt: now + positive(begin.expires_in, DEFAULT_EXPIRES_IN_SEC) * 1_000
  }
}

export async function pollDingTalkRegistration(
  session: DingTalkRegistrationSession,
  options?: DingTalkRegisterOptions
): Promise<DingTalkRegistrationPollResult> {
  const now = (options?.now ?? Date.now)()
  if (now >= session.expiresAt) {
    return { status: 'expired' }
  }
  const transient = (error: string): DingTalkRegistrationPollResult => {
    session.failingSince ??= now
    return now - session.failingSince < TRANSIENT_WINDOW_MS
      ? { status: 'pending', nextIntervalSec: session.intervalSec }
      : { status: 'error', error }
  }
  let body: Record<string, unknown>
  try {
    body = await post('/app/registration/poll', { device_code: session.deviceCode }, options)
  } catch (error) {
    return transient(error instanceof Error ? error.message : 'registration_poll_failed')
  }
  const status = String(body.status ?? '')
    .trim()
    .toUpperCase()
  if (status === 'WAITING') {
    session.failingSince = undefined
    return { status: 'pending', nextIntervalSec: session.intervalSec }
  }
  if (status === 'SUCCESS') {
    const clientId = asDingTalkString(body.client_id)?.trim()
    const clientSecret = asDingTalkString(body.client_secret)?.trim()
    return clientId && clientSecret
      ? { status: 'completed', clientId, clientSecret }
      : { status: 'error', error: 'registration_missing_credentials' }
  }
  if (status === 'EXPIRED') {
    return { status: 'expired' }
  }
  if (status === 'FAIL') {
    const reason = asDingTalkString(body.fail_reason)
    return { status: 'denied', ...(reason ? { message: reason.slice(0, 200) } : {}) }
  }
  return transient('registration_unknown_status')
}
