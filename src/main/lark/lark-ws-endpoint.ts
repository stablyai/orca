// Endpoint discovery for Feishu/Lark WebSocket Long Connections (`POST /callback/ws/endpoint`).
import { getDomain } from 'tldts'
import { mainSessionFetch } from '../network/main-session-fetch'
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

/** Feishu names a second host for the socket, such as msg-frontier.feishu.cn for open.feishu.cn. */
function isSocketOfServer(socketUrl: string, serverAddress: string): boolean {
  const { protocol, hostname } = new URL(socketUrl)
  const own = new URL(`https://${serverAddress}`).hostname
  // Customers of one hosting company, such as a.github.io and b.github.io, are not one domain.
  const domainOf = (host: string) => getDomain(host, { allowPrivateDomains: true })
  const domain = domainOf(own)
  return (
    protocol === 'wss:' && (hostname === own || (domain !== null && domain === domainOf(hostname)))
  )
}

type LarkWsEndpointResult =
  | { ok: true; url: string; serviceId: number; rawConfig: unknown }
  | { ok: false; retryable: true }
  | { ok: false; retryable: false; code: number; authRejected: boolean; error: string }

export async function pullLarkWsEndpoint(opts: {
  domain: string
  appId: string
  appSecret: string
  serverAddress?: string
}): Promise<LarkWsEndpointResult> {
  try {
    const res = await mainSessionFetch(`${opts.domain.replace(/\/+$/, '')}/callback/ws/endpoint`, {
      method: 'POST',
      redirect: 'error',
      headers: ENDPOINT_HEADERS,
      body: JSON.stringify({ AppID: opts.appId, AppSecret: opts.appSecret }),
      signal: AbortSignal.timeout(15_000)
    })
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
    if (opts.serverAddress && !isSocketOfServer(url, opts.serverAddress)) {
      const error = `live connection refused: not an encrypted address of ${opts.serverAddress}'s domain`
      return { ok: false, retryable: false, code: 0, authRejected: false, error }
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
