// Endpoint discovery for Feishu/Lark WebSocket Long Connections (`POST /callback/ws/endpoint`).
import { mainSessionFetch } from '../network/main-session-fetch'
import { joinLarkRequestUrl, resolveLarkWsEndpointBaseUrl } from './lark-endpoint-overrides'
import {
  asLarkNumber,
  asLarkRecord,
  asLarkString,
  isLarkAuthErrorCode
} from './lark-http-transport'

const ENDPOINT_HEADERS = {
  'Content-Type': 'application/json',
  locale: 'zh',
  'User-Agent': 'orca-lark-ws/1.0'
}
const WS_ENDPOINT_RETRYABLE_CODE = 1000040343
// Live `/callback/ws/endpoint` rejects bad AppID/AppSecret with 1000040345 rather than REST codes.
const WS_ENDPOINT_INVALID_CREDENTIALS_CODE = 1000040345

export type LarkWsEndpointResult =
  | { ok: true; url: string; serviceId: number; rawConfig: unknown }
  | { ok: false; retryable: true }
  | { ok: false; retryable: false; code: number; authRejected: boolean; error: string }

export async function pullLarkWsEndpoint(opts: {
  domain: string
  appId: string
  appSecret: string
}): Promise<LarkWsEndpointResult> {
  try {
    const endpointBaseUrl = resolveLarkWsEndpointBaseUrl(opts.domain)
    const res = await mainSessionFetch(
      joinLarkRequestUrl(endpointBaseUrl, '/callback/ws/endpoint'),
      {
        method: 'POST',
        headers: ENDPOINT_HEADERS,
        body: JSON.stringify({ AppID: opts.appId, AppSecret: opts.appSecret }),
        signal: AbortSignal.timeout(15_000)
      }
    )
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined)
      return { ok: false, retryable: true }
    }
    const body = asLarkRecord(await res.json())
    const code = asLarkNumber(body?.code)
    if (code === undefined || code === WS_ENDPOINT_RETRYABLE_CODE) {
      return { ok: false, retryable: true }
    }
    // Check code before reading data so fatal error bodies without `data` surface as failed (SDK destructures data first).
    if (code !== 0) {
      const msg = code === 1 ? 'system busy' : (asLarkString(body?.msg) ?? '')
      return {
        ok: false,
        retryable: false,
        code,
        authRejected: code === WS_ENDPOINT_INVALID_CREDENTIALS_CODE || isLarkAuthErrorCode(code),
        error: `pullConnectConfig failed: code=${code}, msg=${msg}`
      }
    }
    const data = asLarkRecord(body?.data)
    const url = asLarkString(data?.URL)
    if (!url) {
      return { ok: false, retryable: true }
    }
    const sid = Number(new URL(url).searchParams.get('service_id') ?? '')
    return {
      ok: true,
      url,
      serviceId: Number.isInteger(sid) ? sid : 0,
      rawConfig: data?.ClientConfig
    }
  } catch {
    return { ok: false, retryable: true }
  }
}
