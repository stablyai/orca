// RFC 8628 QR Scan-to-Create client for Feishu/Lark (`POST /oauth/v1/app/registration`).
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import {
  LARK_APP_ID_PATTERN,
  LARK_CALLBACKS,
  LARK_SETUP_TENANT_SCOPES,
  LARK_TENANT_EVENTS,
  larkEndpoints,
  type LarkRegion
} from '#shared/connector-bot-lark-contract'
import { mainSessionFetch } from '../network/main-session-fetch'
import { asLarkNumber, asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'

const REGISTRATION_PATH = '/oauth/v1/app/registration'
const SDK_SOURCE = 'node-sdk/orca'
const DEFAULT_POLL_INTERVAL_SEC = 5
const DEFAULT_EXPIRES_IN_SEC = 600
const DEFAULT_TIMEOUT_MS = 15_000
const gzipAsync = promisify(gzip)

export type LarkRegistrationSession = {
  deviceCode: string
  verificationUriComplete: string
  intervalSec: number
  expiresAt: number
  /** Where the person is. */
  region: LarkRegion
  /** Whose accounts server knows the code: Feishu's, until it says that the person is on Lark. */
  pollRegion: LarkRegion
}

export type LarkRegistrationPollResult =
  | { status: 'pending'; region: LarkRegion; nextIntervalSec: number }
  | { status: 'domain_switched'; region: LarkRegion; nextIntervalSec: number }
  | {
      status: 'completed'
      clientId: string
      clientSecret: string
      region: LarkRegion
      ownerOpenId?: string
      ownerName?: string
      tenantName?: string
    }
  | { status: 'expired' }
  | { status: 'denied'; message?: string }
  | { status: 'error'; error: string; message?: string }

export type LarkRegisterOptions = {
  accountsBaseUrlByRegion?: Partial<Record<LarkRegion, string>>
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
}

function accountsBaseUrl(region: LarkRegion, options?: LarkRegisterOptions): string {
  const configured = options?.accountsBaseUrlByRegion?.[region]
  return (configured ?? larkEndpoints(region).accountsBaseUrl).replace(/\/+$/, '')
}

function parseTenantBrand(raw: LarkRawRecord): LarkRegion | null {
  const brand = asLarkString(asLarkRecord(raw.user_info)?.tenant_brand)?.toLowerCase()
  return brand === 'feishu' || brand === 'lark' ? brand : null
}

async function postRegistrationForm(
  region: LarkRegion,
  params: Record<string, string>,
  options?: LarkRegisterOptions
): Promise<{ status: number; body: LarkRawRecord }> {
  const fetchImpl = options?.fetchImpl ?? mainSessionFetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  timer.unref?.()
  try {
    const response = await fetchImpl(`${accountsBaseUrl(region, options)}${REGISTRATION_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      redirect: 'error',
      signal: controller.signal
    })
    let parsed: LarkRawRecord | null = null
    try {
      parsed = asLarkRecord(JSON.parse(await response.text()))
    } catch {
      parsed = null
    }
    return { status: response.status, body: parsed ?? {} }
  } finally {
    clearTimeout(timer)
  }
}

async function encodeLarkAddons(addons: {
  preset: boolean
  scopes: { tenant: readonly string[] }
  events: { items: { tenant: readonly string[] } }
  callbacks: { items: readonly string[] }
}): Promise<string> {
  // Fixed platform pipeline matching @larksuiteoapi/node-sdk: JSON -> gzip -> base64url (no padding).
  const compressed = await gzipAsync(Buffer.from(JSON.stringify(addons), 'utf8'))
  return compressed.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function buildLarkRegistrationUrl(
  rawUrl: string,
  input: { region: LarkRegion; botName: string; botDesc?: string },
  userCode?: string
): Promise<string> {
  let url = new URL(rawUrl)
  if (input.region === 'lark') {
    const { pathname, search } = url
    url = new URL(larkEndpoints('lark').openApiBaseUrl)
    url.pathname = pathname
    url.search = search
  }
  if (userCode) {
    url.searchParams.set('user_code', userCode)
  }
  url.searchParams.set('from', 'sdk')
  url.searchParams.set('source', SDK_SOURCE)
  url.searchParams.set('tp', 'sdk')
  url.searchParams.set('name', input.botName)
  url.searchParams.set('desc', input.botDesc ?? `Ask ${input.botName} from Feishu or Lark.`)
  const encodedAddons = await encodeLarkAddons({
    preset: false,
    scopes: { tenant: [...LARK_SETUP_TENANT_SCOPES] },
    events: { items: { tenant: [...LARK_TENANT_EVENTS] } },
    callbacks: { items: [...LARK_CALLBACKS] }
  })
  url.searchParams.set('addons', encodedAddons)
  url.searchParams.set('createOnly', 'true')
  return url.toString()
}

/** A code always comes from Feishu's accounts server, as in Lark's own SDK and CLI. Lark's page calls
 *  one from Lark's server expired. */
export async function beginLarkRegistration(
  input: {
    region: LarkRegion
    botName: string
    botDesc?: string
  },
  options?: LarkRegisterOptions
): Promise<LarkRegistrationSession> {
  // Best-effort init probe per RFC 8628 registration flow; proceeds directly to begin even if skipped.
  try {
    await postRegistrationForm('feishu', { action: 'init' }, options)
  } catch {
    // Let begin surface any real network/platform error.
  }

  const { status, body } = await postRegistrationForm(
    'feishu',
    {
      action: 'begin',
      archetype: 'PersonalAgent',
      auth_method: 'client_secret',
      request_user_info: input.region === 'lark' ? 'open_id tenant_brand' : 'open_id'
    },
    options
  )

  const deviceCode = asLarkString(body.device_code)
  const rawVerificationUri =
    asLarkString(body.verification_uri_complete) ?? asLarkString(body.verification_uri)
  if (status >= 400 || !deviceCode || !rawVerificationUri) {
    const errorCode = asLarkString(body.error) ?? `http_${status}`
    const desc =
      asLarkString(body.error_description) ?? asLarkString(body.msg) ?? 'Registration failed'
    console.warn('[lark] startQr', { region: input.region, status: errorCode })
    throw new Error(`Lark registration begin failed (${errorCode}): ${desc}`)
  }

  const userCode = body.verification_uri_complete ? undefined : asLarkString(body.user_code)
  const verificationUriComplete = await buildLarkRegistrationUrl(
    rawVerificationUri,
    input,
    userCode
  )
  const now = (options?.now ?? Date.now)()
  const expiresInSec =
    asLarkNumber(body.expires_in) ?? asLarkNumber(body.expire_in) ?? DEFAULT_EXPIRES_IN_SEC
  const intervalSec = asLarkNumber(body.interval) ?? DEFAULT_POLL_INTERVAL_SEC
  console.info('[lark] startQr', {
    region: input.region,
    status: 'ok',
    expires_in: expiresInSec,
    interval: intervalSec
  })
  return {
    deviceCode,
    verificationUriComplete,
    intervalSec,
    expiresAt: now + expiresInSec * 1_000,
    region: input.region,
    pollRegion: 'feishu'
  }
}

export async function pollLarkRegistration(
  session: LarkRegistrationSession,
  options?: LarkRegisterOptions
): Promise<LarkRegistrationPollResult> {
  const result = await pollLarkRegistrationOnce(session, options)
  const region =
    result.status === 'pending' ||
    result.status === 'domain_switched' ||
    result.status === 'completed'
      ? result.region
      : session.region
  console.info('[lark] pollQr', {
    region,
    status: result.status,
    ...(result.status === 'error' ? { error: result.error } : {})
  })
  return result
}

async function pollLarkRegistrationOnce(
  session: LarkRegistrationSession,
  options?: LarkRegisterOptions
): Promise<LarkRegistrationPollResult> {
  const isExpired = (): boolean => (options?.now ?? Date.now)() >= session.expiresAt
  if (isExpired()) {
    return { status: 'expired' }
  }

  const { status, body } = await postRegistrationForm(
    session.pollRegion,
    { action: 'poll', device_code: session.deviceCode },
    options
  )

  const earlyError = asLarkString(body.error)
  // Also after the answer: by then the window offers a new code.
  if (earlyError === 'expired_token' || isExpired()) {
    return { status: 'expired' }
  }
  if (earlyError === 'access_denied') {
    return {
      status: 'denied',
      message: asLarkString(body.error_description) ?? asLarkString(body.msg)
    }
  }
  const errorDesc = asLarkString(body.error_description) ?? asLarkString(body.msg)
  const detectedBrand = parseTenantBrand(body)
  const clientId = asLarkString(body.client_id)
  const clientSecret = asLarkString(body.client_secret)
  const userInfo = asLarkRecord(body.user_info)
  const ownerOpenId = asLarkString(userInfo?.open_id)
  const ownerName = asLarkString(userInfo?.name)
  const tenantName = asLarkString(userInfo?.tenant_name) ?? asLarkString(body.tenant_name)

  const isWaiting = earlyError === 'authorization_pending' || earlyError === 'slow_down'
  const code = asLarkNumber(body.code) ?? 0
  if (!isWaiting && (earlyError || status >= 400 || code !== 0)) {
    const error = earlyError ?? (status >= 400 ? `http_${status}` : `code_${code}`)
    return { status: 'error', error, message: errorDesc }
  }
  if (detectedBrand === 'lark' && session.pollRegion === 'feishu') {
    // Lark's server has the login: one that comes with this answer is not used.
    return { status: 'domain_switched', region: 'lark', nextIntervalSec: session.intervalSec }
  }
  if (!isWaiting && clientId && clientSecret) {
    const region = detectedBrand ?? session.region
    // The app secret goes to the server of this region next, so it has to be the one that answered.
    if (region !== session.pollRegion) {
      return { status: 'error', error: 'region_unclear' }
    }
    if (!LARK_APP_ID_PATTERN.test(clientId)) {
      return { status: 'error', error: 'invalid_credentials' }
    }
    return {
      status: 'completed',
      clientId,
      clientSecret,
      region,
      ownerOpenId,
      ownerName,
      tenantName
    }
  }
  // Also an answer that says nothing yet, as Lark's own tools take it.
  const nextIntervalSec = session.intervalSec + (earlyError === 'slow_down' ? 5 : 0)
  return { status: 'pending', region: session.region, nextIntervalSec }
}
