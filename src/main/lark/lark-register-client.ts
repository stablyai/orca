// RFC 8628 QR Scan-to-Create client for Feishu/Lark (`POST /oauth/v1/app/registration`).
import {
  LARK_CALLBACKS,
  LARK_SETUP_TENANT_SCOPES,
  LARK_TENANT_EVENTS,
  larkEndpoints,
  type LarkRegion
} from '../../shared/connector-bot-lark-contract'
import { asLarkNumber, asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'

const REGISTRATION_PATH = '/oauth/v1/app/registration'
const DEFAULT_POLL_INTERVAL_SEC = 5
const DEFAULT_EXPIRES_IN_SEC = 600
const DEFAULT_TIMEOUT_MS = 15_000

export type LarkRegistrationSession = {
  deviceCode: string
  verificationUriComplete: string
  intervalSec: number
  expiresAt: number
  region: LarkRegion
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
  const brand = (
    asLarkString(asLarkRecord(raw.user_info)?.tenant_brand) ?? asLarkString(raw.tenant_brand)
  )?.toLowerCase()
  return brand === 'feishu' || brand === 'lark' ? brand : null
}

async function postRegistrationForm(
  region: LarkRegion,
  params: Record<string, string>,
  options?: LarkRegisterOptions
): Promise<{ status: number; body: LarkRawRecord }> {
  const fetchImpl = options?.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  timer.unref?.()
  try {
    const response = await fetchImpl(`${accountsBaseUrl(region, options)}${REGISTRATION_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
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
    await postRegistrationForm(input.region, { action: 'init' }, options)
  } catch {
    // Let begin surface any real network/platform error.
  }

  const appPreset = {
    name: input.botName,
    desc: input.botDesc ?? `Ask ${input.botName} from Feishu or Lark.`
  }
  const addons = {
    preset: false,
    scopes: { tenant: [...LARK_SETUP_TENANT_SCOPES] },
    events: { items: { tenant: [...LARK_TENANT_EVENTS] } },
    callbacks: { items: [...LARK_CALLBACKS] }
  }

  const { status, body } = await postRegistrationForm(
    input.region,
    {
      action: 'begin',
      archetype: 'PersonalAgent',
      auth_method: 'client_secret',
      request_user_info: 'open_id',
      create_only: 'true',
      app_preset: JSON.stringify(appPreset),
      addons: JSON.stringify(addons)
    },
    options
  )

  const deviceCode = asLarkString(body.device_code)
  const verificationUriComplete =
    asLarkString(body.verification_uri_complete) ?? asLarkString(body.verification_uri)
  if (status >= 400 || !deviceCode || !verificationUriComplete) {
    const errorCode = asLarkString(body.error) ?? `http_${status}`
    const desc =
      asLarkString(body.error_description) ?? asLarkString(body.msg) ?? 'Registration failed'
    throw new Error(`Lark registration begin failed (${errorCode}): ${desc}`)
  }

  const now = (options?.now ?? Date.now)()
  const expiresInSec = asLarkNumber(body.expires_in) ?? DEFAULT_EXPIRES_IN_SEC
  const intervalSec = asLarkNumber(body.interval) ?? DEFAULT_POLL_INTERVAL_SEC
  return {
    deviceCode,
    verificationUriComplete,
    intervalSec,
    expiresAt: now + expiresInSec * 1_000,
    region: input.region
  }
}

export async function pollLarkRegistration(
  session: LarkRegistrationSession,
  options?: LarkRegisterOptions & {
    onStatusChange?: (status: 'domain_switched', nextRegion: LarkRegion) => void
  }
): Promise<LarkRegistrationPollResult> {
  if ((options?.now ?? Date.now)() >= session.expiresAt) {
    return { status: 'expired' }
  }

  const { status, body } = await postRegistrationForm(
    session.region,
    { action: 'poll', device_code: session.deviceCode },
    options
  )

  const detectedBrand = parseTenantBrand(body)
  const clientId = asLarkString(body.client_id)
  const clientSecret = asLarkString(body.client_secret)
  const userInfo = asLarkRecord(body.user_info)
  const ownerOpenId = asLarkString(userInfo?.open_id)
  const ownerName = asLarkString(userInfo?.name)
  const tenantName = asLarkString(userInfo?.tenant_name) ?? asLarkString(body.tenant_name)

  if (detectedBrand && detectedBrand !== session.region) {
    options?.onStatusChange?.('domain_switched', detectedBrand)
    if (clientId && clientSecret) {
      return {
        status: 'completed',
        clientId,
        clientSecret,
        region: detectedBrand,
        ownerOpenId,
        ownerName,
        tenantName
      }
    }
    return {
      status: 'domain_switched',
      region: detectedBrand,
      nextIntervalSec: session.intervalSec
    }
  }

  if (status < 400 && clientId && clientSecret) {
    return {
      status: 'completed',
      clientId,
      clientSecret,
      region: detectedBrand ?? session.region,
      ownerOpenId,
      ownerName,
      tenantName
    }
  }

  const errorCode = asLarkString(body.error)
  const errorDesc = asLarkString(body.error_description) ?? asLarkString(body.msg)
  if (errorCode === 'authorization_pending') {
    return { status: 'pending', region: session.region, nextIntervalSec: session.intervalSec }
  }
  if (errorCode === 'slow_down') {
    return { status: 'pending', region: session.region, nextIntervalSec: session.intervalSec + 5 }
  }
  if (errorCode === 'expired_token') {
    return { status: 'expired' }
  }
  if (errorCode === 'access_denied') {
    return { status: 'denied', message: errorDesc }
  }
  return { status: 'error', error: errorCode ?? `http_${status}`, message: errorDesc }
}
