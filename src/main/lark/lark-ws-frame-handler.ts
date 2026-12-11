// Feishu/Lark WS inbound frames: DataCache fragments (lib/index.js:102241-102329), ping/pong (102862-102941), event dispatch & ACK (102942-102992).
import type { RawData } from 'ws'
import { asLarkRecord, type LarkRawRecord } from './lark-http-transport'
import { decodePbbp2Frame, encodePbbp2Frame, type Pbbp2Frame } from './lark-pbbp2'
import {
  LARK_WS_FRAME_METHOD,
  LARK_WS_HEADER,
  LARK_WS_HTTP_STATUS,
  LARK_WS_MESSAGE_TYPE,
  parseLarkClientConfigPatch,
  rawDataToBuffer,
  unwrapLarkEventEnvelope,
  type LarkWsClientConfigPatch
} from './lark-ws-protocol'

const FRAGMENT_TTL_MS = 10_000
const MAX_FRAGMENT_COUNT = 1024

export type LarkWsEventHandler = (payload: unknown) => unknown
export type LarkWsEventHandlers = Record<string, LarkWsEventHandler>

type FragmentEntry = { chunks: (Buffer | undefined)[]; received: number; createdAt: number }

function parseEventJson(buf: Buffer): LarkRawRecord {
  const parsed = asLarkRecord(JSON.parse(buf.toString('utf-8')))
  if (!parsed) {
    throw new Error('event payload is not a JSON object')
  }
  return parsed
}

/** Reassembles multi-part event frames by message_id with 10s TTL and no idle interval timer. */
export class LarkFragmentCache {
  private readonly entries = new Map<string, FragmentEntry>()
  private readonly now: () => number
  private readonly ttlMs: number
  private sweepTimer: ReturnType<typeof setTimeout> | undefined

  constructor(options: { now?: () => number; ttlMs?: number } = {}) {
    this.now = options.now ?? Date.now
    this.ttlMs = options.ttlMs ?? FRAGMENT_TTL_MS
  }

  merge(params: {
    messageId: string
    sum: number
    seq: number
    data: Buffer
  }): LarkRawRecord | null {
    const { messageId, sum, seq, data } = params
    if (
      !messageId ||
      !Number.isInteger(sum) ||
      sum <= 0 ||
      sum > MAX_FRAGMENT_COUNT ||
      !Number.isInteger(seq) ||
      seq < 0 ||
      seq >= sum
    ) {
      throw new Error(`invalid event fragment metadata (sum: ${sum}, seq: ${seq})`)
    }
    this.sweepExpired()

    const existing = this.entries.get(messageId)
    if (!existing && sum === 1) {
      return parseEventJson(data)
    }
    let entry = existing
    if (!entry) {
      entry = {
        chunks: Array.from<Buffer | undefined>({ length: sum }),
        received: 0,
        createdAt: this.now()
      }
      this.entries.set(messageId, entry)
      this.scheduleSweep()
    } else if (sum !== entry.chunks.length) {
      throw new Error(
        `invalid event fragment metadata (sum: ${sum} differs from first fragment's ${entry.chunks.length}, seq: ${seq})`
      )
    }
    if (entry.chunks[seq] === undefined) {
      entry.received += 1
    }
    entry.chunks[seq] = data
    if (entry.received < entry.chunks.length) {
      return null
    }
    this.entries.delete(messageId)
    if (this.entries.size === 0) {
      clearTimeout(this.sweepTimer)
      this.sweepTimer = undefined
    }
    return parseEventJson(Buffer.concat(entry.chunks.filter((c): c is Buffer => c !== undefined)))
  }

  clear(): void {
    clearTimeout(this.sweepTimer)
    this.sweepTimer = undefined
    this.entries.clear()
  }

  private sweepExpired(): void {
    const cutoff = this.now() - this.ttlMs
    for (const [key, entry] of this.entries) {
      if (entry.createdAt < cutoff) {
        this.entries.delete(key)
      }
    }
    if (this.entries.size === 0) {
      clearTimeout(this.sweepTimer)
      this.sweepTimer = undefined
    }
  }

  private scheduleSweep(): void {
    if (this.sweepTimer) {
      return
    }
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = undefined
      this.sweepExpired()
      if (this.entries.size > 0) {
        this.scheduleSweep()
      }
    }, this.ttlMs)
    this.sweepTimer.unref?.()
  }
}

export function encodeLarkPingFrame(serviceId: number): Buffer {
  return encodePbbp2Frame({
    seqId: 0n,
    logId: 0n,
    service: serviceId,
    method: LARK_WS_FRAME_METHOD.CONTROL,
    headers: [{ key: LARK_WS_HEADER.TYPE, value: LARK_WS_MESSAGE_TYPE.PING }]
  })
}

export async function processLarkInboundRaw(params: {
  raw: RawData
  fragmentCache: LarkFragmentCache
  handlers: LarkWsEventHandlers
  onConfigPatch: (patch: LarkWsClientConfigPatch) => void
}): Promise<Buffer | null> {
  const frame: Pbbp2Frame = decodePbbp2Frame(rawDataToBuffer(params.raw))
  if (frame.method === LARK_WS_FRAME_METHOD.CONTROL) {
    const type = frame.headers.find((h) => h.key === LARK_WS_HEADER.TYPE)?.value
    if (type === LARK_WS_MESSAGE_TYPE.PONG && frame.payload && frame.payload.byteLength > 0) {
      try {
        params.onConfigPatch(
          parseLarkClientConfigPatch(JSON.parse(frame.payload.toString('utf-8')))
        )
      } catch {}
    }
    return null
  }
  if (frame.method !== LARK_WS_FRAME_METHOD.DATA) {
    return null
  }
  const headers = Object.fromEntries(frame.headers.map((h) => [h.key, h.value]))
  if (headers[LARK_WS_HEADER.TYPE] !== LARK_WS_MESSAGE_TYPE.EVENT) {
    return null
  }
  const merged = params.fragmentCache.merge({
    messageId: headers[LARK_WS_HEADER.MESSAGE_ID] ?? '',
    sum: Number(headers[LARK_WS_HEADER.SUM]),
    seq: Number(headers[LARK_WS_HEADER.SEQ]),
    data: frame.payload ?? Buffer.alloc(0)
  })
  if (!merged) {
    return null
  }
  const { eventType, payload } = unwrapLarkEventEnvelope(merged)
  const respPayload: { code: number; data?: string } = { code: LARK_WS_HTTP_STATUS.OK }
  const startTime = Date.now()
  const handler = eventType ? params.handlers[eventType] : undefined
  if (handler) {
    try {
      const result = await handler(payload)
      if (result !== undefined && result !== null && result !== false && result !== '') {
        respPayload.data = Buffer.from(JSON.stringify(result), 'utf-8').toString('base64')
      }
    } catch (error) {
      respPayload.code = LARK_WS_HTTP_STATUS.INTERNAL_SERVER_ERROR
      console.warn('[lark-ws] event handler failed', error)
    }
  }
  return encodePbbp2Frame({
    ...frame,
    headers: [
      ...frame.headers,
      { key: LARK_WS_HEADER.BIZ_RT, value: String(Math.max(0, Date.now() - startTime)) }
    ],
    payload: Buffer.from(JSON.stringify(respPayload), 'utf-8')
  })
}
