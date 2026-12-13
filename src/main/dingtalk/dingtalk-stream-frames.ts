// Stream wire frames: parse inbound JSON frames and build their ACKs.
import { networkInterfaces } from 'node:os'
import { DINGTALK_API_BASE_URL } from '../../shared/connector-bot-dingtalk-contract'
import { mainSessionFetch } from '../network/main-session-fetch'
import { asDingTalkRecord, asDingTalkString, isDingTalkCredentialCode } from './dingtalk-http'

export const DINGTALK_TOPIC_BOT_MESSAGE = '/v1.0/im/bot/messages/get'
const USER_AGENT = 'orca-dingtalk-stream/1.0'
const OPEN_TIMEOUT_MS = 15_000

export type DingTalkStreamOpenOptions = {
  clientId: string
  clientSecret: string
  baseUrl?: string
  fetchImpl?: typeof fetch
  handshakeTimeoutMs?: number
}

export type OpenResult =
  | { ok: true; url: string }
  | { ok: false; retryable: true }
  | { ok: false; retryable: false; authRejected: boolean; detail: string }

export type DingTalkStreamFrame = {
  type: string
  headers: { topic: string; messageId: string; [key: string]: unknown }
  data: string
}

function firstLanIp(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address
      }
    }
  }
  return ''
}

export function ackFrame(messageId: string, data = '{"success":true}'): string {
  return JSON.stringify({
    code: 200,
    headers: { contentType: 'application/json', messageId },
    message: 'ok',
    data
  })
}

export function parseStreamFrame(raw: string): DingTalkStreamFrame | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const record = asDingTalkRecord(parsed)
  const headers = asDingTalkRecord(record?.headers)
  const type = asDingTalkString(record?.type)
  const messageId = asDingTalkString(headers?.messageId)
  if (!record || !headers || !type || !messageId) {
    return null
  }
  return {
    type,
    headers: { ...headers, topic: asDingTalkString(headers.topic) ?? '', messageId },
    data: typeof record.data === 'string' ? record.data : ''
  }
}

async function tokenRejected(opts: DingTalkStreamOpenOptions, base: string): Promise<boolean> {
  try {
    const res = await (opts.fetchImpl ?? mainSessionFetch)(`${base}/v1.0/oauth2/accessToken`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appKey: opts.clientId, appSecret: opts.clientSecret }),
      signal: AbortSignal.timeout(OPEN_TIMEOUT_MS)
    })
    void res.body?.cancel().catch(() => undefined)
    return res.status === 400 || res.status === 401
  } catch {
    return false
  }
}

export async function openDingTalkStream(opts: DingTalkStreamOpenOptions): Promise<OpenResult> {
  const base = (opts.baseUrl ?? DINGTALK_API_BASE_URL).replace(/\/+$/, '')
  try {
    const res = await (opts.fetchImpl ?? mainSessionFetch)(
      `${base}/v1.0/gateway/connections/open`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': USER_AGENT
        },
        body: JSON.stringify({
          clientId: opts.clientId,
          clientSecret: opts.clientSecret,
          subscriptions: [
            { type: 'SYSTEM', topic: 'ping' },
            { type: 'SYSTEM', topic: 'disconnect' },
            { type: 'CALLBACK', topic: DINGTALK_TOPIC_BOT_MESSAGE }
          ],
          ua: USER_AGENT,
          localIp: firstLanIp()
        }),
        signal: AbortSignal.timeout(opts.handshakeTimeoutMs ?? OPEN_TIMEOUT_MS)
      }
    )
    let body: Record<string, unknown> | null = null
    try {
      body = asDingTalkRecord(await res.json())
    } catch {}
    const code = asDingTalkString(body?.code) ?? null
    if (!res.ok) {
      // connections/open answers bad credentials with 401 (authFailed); a 400 is checked on the token call.
      if (
        isDingTalkCredentialCode(code) ||
        res.status === 401 ||
        (res.status === 400 && (await tokenRejected(opts, base)))
      ) {
        return {
          ok: false,
          retryable: false,
          authRejected: true,
          detail: `HTTP ${res.status} ${code}`
        }
      }
      // A 403 is QpsLimit (retry) or a robot without Stream mode (fails as 'other', retried later):
      // neither is the credentials' fault.
      const rateLimited = res.status === 429 || (code?.includes('QpsLimit') ?? false)
      return res.status >= 500 || res.status === 408 || rateLimited
        ? { ok: false, retryable: true }
        : {
            ok: false,
            retryable: false,
            authRejected: false,
            detail: `HTTP ${res.status} ${code ?? ''}`.trim()
          }
    }
    const endpoint = asDingTalkString(body?.endpoint)
    const ticket = asDingTalkString(body?.ticket)
    if (!endpoint || !ticket) {
      return { ok: false, retryable: true }
    }
    const url = new URL(endpoint)
    url.searchParams.set('ticket', ticket)
    return { ok: true, url: url.toString() }
  } catch {
    return { ok: false, retryable: true }
  }
}
