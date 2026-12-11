// Feishu/Lark WS protocol helpers: endpoint discovery (lib/index.js:102584-102656), socket open/detach (102535-102544, 102657-102710), envelope unwrap (100893-100916).
import type WebSocket from 'ws'
import type { RawData } from 'ws'
import { createEnvProxiedWebSocket } from '../../shared/network/websocket/env-proxy-websocket-agent'
import { fetchWithNodeEnvProxy } from '../network/node-env-proxy-fetch'
import { asLarkNumber, asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'

export const LARK_WS_FRAME_METHOD = { CONTROL: 0, DATA: 1 } as const
export const LARK_WS_HEADER = {
  TYPE: 'type',
  MESSAGE_ID: 'message_id',
  SUM: 'sum',
  SEQ: 'seq',
  TRACE_ID: 'trace_id',
  BIZ_RT: 'biz_rt'
} as const
export const LARK_WS_MESSAGE_TYPE = {
  EVENT: 'event',
  CARD: 'card',
  PING: 'ping',
  PONG: 'pong'
} as const
// SDK ErrorCode enum: ok=0, system_busy=1, forbidden=403, auth_failed=514, internal_error=1000040343, exceed_conn_limit=1000040350.
export const LARK_WS_ERROR_CODE = { OK: 0, SYSTEM_BUSY: 1, INTERNAL_ERROR: 1000040343 } as const
export const LARK_WS_HTTP_STATUS = { OK: 200, INTERNAL_SERVER_ERROR: 500 } as const
export const LARK_WS_DEFAULT_CONFIG = {
  pingIntervalMs: 120_000,
  reconnectCount: -1,
  reconnectIntervalMs: 120_000,
  reconnectNonceMs: 30_000
} as const

const ENDPOINT_TIMEOUT_MS = 15_000

export type LarkWsClientConfigPatch = {
  pingIntervalMs?: number
  reconnectCount?: number
  reconnectIntervalMs?: number
  reconnectNonceMs?: number
}

export type LarkWsEndpointResult =
  | {
      ok: true
      connectUrl: string
      deviceId: string
      serviceId: string
      configPatch: LarkWsClientConfigPatch
    }
  | { ok: false; retryable: boolean; error?: string }

export function rawDataToBuffer(raw: RawData): Buffer {
  if (Buffer.isBuffer(raw)) {
    return raw
  }
  if (Array.isArray(raw)) {
    return Buffer.concat(raw)
  }
  return Buffer.from(raw)
}

export function parseLarkClientConfigPatch(raw: unknown): LarkWsClientConfigPatch {
  const rec = asLarkRecord(raw)
  if (!rec) {
    return {}
  }
  const pingSec = asLarkNumber(rec.PingInterval)
  const reconnectCount = asLarkNumber(rec.ReconnectCount)
  const intervalSec = asLarkNumber(rec.ReconnectInterval)
  const nonceSec = asLarkNumber(rec.ReconnectNonce)
  return {
    ...(pingSec !== undefined && pingSec > 0 ? { pingIntervalMs: pingSec * 1000 } : {}),
    ...(reconnectCount !== undefined && Number.isInteger(reconnectCount) ? { reconnectCount } : {}),
    ...(intervalSec !== undefined && intervalSec >= 0
      ? { reconnectIntervalMs: intervalSec * 1000 }
      : {}),
    ...(nonceSec !== undefined && nonceSec >= 0 ? { reconnectNonceMs: nonceSec * 1000 } : {})
  }
}

export async function pullLarkWsEndpoint(params: {
  domain: string
  appId: string
  appSecret: string
  fetchFn?: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<LarkWsEndpointResult> {
  if (params.signal?.aborted) {
    return { ok: false, retryable: true }
  }
  const fetchFn = params.fetchFn ?? fetchWithNodeEnvProxy
  const url = `${params.domain.replace(/\/+$/, '')}/callback/ws/endpoint`
  const controller = new AbortController()
  const onAbort = (): void => controller.abort()
  params.signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? ENDPOINT_TIMEOUT_MS)
  timer.unref?.()
  try {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        locale: 'zh',
        'User-Agent': 'orca-lark-ws/1.0'
      },
      body: JSON.stringify({ AppID: params.appId, AppSecret: params.appSecret }),
      signal: controller.signal
    })
    if (!response.ok) {
      return { ok: false, retryable: true }
    }
    const body = asLarkRecord(await response.json())
    const code = asLarkNumber(body?.code)
    if (code === undefined) {
      return { ok: false, retryable: true }
    }
    if (code !== LARK_WS_ERROR_CODE.OK) {
      const reason =
        code === LARK_WS_ERROR_CODE.SYSTEM_BUSY ? 'system busy' : (asLarkString(body?.msg) ?? '')
      return code === LARK_WS_ERROR_CODE.INTERNAL_ERROR
        ? { ok: false, retryable: true }
        : {
            ok: false,
            retryable: false,
            error: `pullConnectConfig failed: code=${code}, msg=${reason}`
          }
    }
    const data = asLarkRecord(body?.data)
    const connectUrl = asLarkString(data?.URL)
    if (!connectUrl) {
      return { ok: false, retryable: true }
    }
    const parsedUrl = new URL(connectUrl)
    if (parsedUrl.protocol !== 'ws:' && parsedUrl.protocol !== 'wss:') {
      return { ok: false, retryable: true }
    }
    return {
      ok: true,
      connectUrl,
      deviceId: parsedUrl.searchParams.get('device_id') ?? '',
      serviceId: parsedUrl.searchParams.get('service_id') ?? '',
      configPatch: parseLarkClientConfigPatch(data?.ClientConfig)
    }
  } catch {
    return { ok: false, retryable: true }
  } finally {
    clearTimeout(timer)
    params.signal?.removeEventListener('abort', onAbort)
  }
}

export function detachAndCloseLarkSocket(socket: WebSocket, force: boolean): void {
  socket.removeAllListeners()
  // Keep an 'error' sink so async abortHandshake() errors cannot crash Node (larksuite/node-sdk#197).
  socket.on('error', () => undefined)
  try {
    if (force) {
      socket.terminate()
    } else {
      socket.close()
    }
  } catch {}
}

export function openLarkWebSocket(params: {
  connectUrl: string
  handshakeTimeoutMs: number
  onPending: (socket: WebSocket, pending: boolean) => void
  onOpen: (socket: WebSocket) => boolean
}): Promise<boolean> {
  let ws: WebSocket
  try {
    ws = createEnvProxiedWebSocket(params.connectUrl)
  } catch {
    return Promise.resolve(false)
  }
  params.onPending(ws, true)
  return new Promise<boolean>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = (ok: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      params.onPending(ws, false)
      resolve(ok)
    }
    const fail = (): void => {
      if (!settled) {
        detachAndCloseLarkSocket(ws, true)
        settle(false)
      }
    }
    if (params.handshakeTimeoutMs > 0) {
      timer = setTimeout(fail, params.handshakeTimeoutMs)
      timer.unref?.()
    }
    ws.once('open', () => (params.onOpen(ws) ? settle(true) : fail()))
    ws.once('error', fail)
    ws.once('close', fail)
  })
}

/** Flattens a Feishu/Lark v2 or v1 event envelope into the shape handlers expect. */
export function unwrapLarkEventEnvelope(raw: LarkRawRecord): {
  eventType: string | undefined
  payload: LarkRawRecord
} {
  const { encrypt: _encrypt, ...target } = raw
  if ('schema' in target) {
    const { header: rawHeader, event: rawEvent, ...rest } = target
    const header = asLarkRecord(rawHeader)
    const event = asLarkRecord(rawEvent)
    return {
      eventType: asLarkString(header?.event_type),
      payload: { ...rest, ...header, ...event }
    }
  }
  const { event: rawEvent, ...rest } = target
  const event = asLarkRecord(rawEvent)
  return { eventType: asLarkString(event?.type), payload: { ...event, ...rest } }
}
