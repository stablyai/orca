// Protobuf wire codec for Feishu/Lark pbbp2.Header (lib/index.js:101512-101631) and pbbp2.Frame (101739-101969),
// plus pure wire payload helpers: ClientConfig patch (102639-102642, 102931-102937), DataCache fragments (102241-102291), and v2 event dispatch/ACK (100910-100916, 102942-102992).
import { asLarkNumber, asLarkRecord, asLarkString } from './lark-http-transport'

export type Pbbp2Header = { key: string; value: string }
export type Pbbp2Frame = {
  seqId: bigint
  logId: bigint
  service: number
  method: number
  headers: Pbbp2Header[]
  payloadEncoding?: string
  payloadType?: string
  payload?: Buffer
  logIdNew?: string
}
export type LarkWsTimingConfig = {
  pingMs: number
  reconnectCount: number
  intervalMs: number
  nonceMs: number
}
export type LarkFragmentMap = Map<string, { chunks: (Buffer | undefined)[]; at: number }>
export type LarkWsEventHandlers = Record<string, (payload: unknown) => unknown>

function encodeVarint(value: bigint): Buffer {
  const bytes: number[] = []
  let v = value < 0n ? BigInt.asUintN(64, value) : value
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n))
    v >>= 7n
  }
  bytes.push(Number(v))
  return Buffer.from(bytes)
}

const varintField = (field: number, value: bigint): Buffer =>
  Buffer.concat([encodeVarint(BigInt(field << 3)), encodeVarint(value)])
const bytesField = (field: number, data: Uint8Array): Buffer =>
  Buffer.concat([
    encodeVarint(BigInt((field << 3) | 2)),
    encodeVarint(BigInt(data.byteLength)),
    data
  ])
const strField = (field: number, value: string): Buffer =>
  bytesField(field, Buffer.from(value, 'utf-8'))

export function encodePbbp2Frame(frame: Pbbp2Frame): Buffer {
  return Buffer.concat([
    varintField(1, frame.seqId),
    varintField(2, frame.logId),
    varintField(3, BigInt(frame.service)),
    varintField(4, BigInt(frame.method)),
    ...frame.headers.map((h) =>
      bytesField(5, Buffer.concat([strField(1, h.key), strField(2, h.value)]))
    ),
    ...(frame.payloadEncoding !== undefined ? [strField(6, frame.payloadEncoding)] : []),
    ...(frame.payloadType !== undefined ? [strField(7, frame.payloadType)] : []),
    ...(frame.payload !== undefined ? [bytesField(8, frame.payload)] : []),
    ...(frame.logIdNew !== undefined ? [strField(9, frame.logIdNew)] : [])
  ])
}

function readVarint(buf: Uint8Array, pos: number, end: number): { value: bigint; next: number } {
  let result = 0n
  let shift = 0n
  while (pos < end) {
    const byte = buf[pos++]!
    if (shift === 63n && byte > 1) {
      throw new Error('pbbp2 varint exceeds 64 bits')
    }
    result |= BigInt(byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      return { value: result, next: pos }
    }
    shift += 7n
    if (shift > 63n) {
      throw new Error('pbbp2 varint exceeds 10 bytes')
    }
  }
  throw new Error('pbbp2 truncated varint')
}

function readBytes(buf: Uint8Array, pos: number, end: number): { slice: Buffer; next: number } {
  const len = readVarint(buf, pos, end)
  if (len.value > BigInt(end - len.next)) {
    throw new Error('pbbp2 field exceeds frame bounds')
  }
  const size = Number(len.value)
  return { slice: Buffer.from(buf.buffer, buf.byteOffset + len.next, size), next: len.next + size }
}

function skipField(buf: Uint8Array, pos: number, end: number, wire: number): number {
  if (wire === 0 || wire === 2) {
    return (wire === 0 ? readVarint(buf, pos, end) : readBytes(buf, pos, end)).next
  }
  if (wire === 1 || wire === 5) {
    const next = pos + (wire === 1 ? 8 : 4)
    if (next > end) {
      throw new Error('pbbp2 truncated fixed field')
    }
    return next
  }
  throw new Error(`pbbp2 unsupported wire type: ${wire}`)
}

function decodeHeader(buf: Uint8Array): Pbbp2Header {
  let key = ''
  let value = ''
  for (let pos = 0; pos < buf.byteLength;) {
    const tag = readVarint(buf, pos, buf.byteLength)
    const field = Number(tag.value >> 3n)
    const wire = Number(tag.value & 7n)
    if (wire === 2 && (field === 1 || field === 2)) {
      const data = readBytes(buf, tag.next, buf.byteLength)
      pos = data.next
      const text = data.slice.toString('utf-8')
      if (field === 1) {
        key = text
      } else {
        value = text
      }
    } else {
      pos = skipField(buf, tag.next, buf.byteLength, wire)
    }
  }
  return { key, value }
}

export function decodePbbp2Frame(buf: Uint8Array): Pbbp2Frame {
  const frame: Pbbp2Frame = { seqId: 0n, logId: 0n, service: 0, method: 0, headers: [] }
  const end = buf.byteLength
  for (let pos = 0; pos < end;) {
    const tag = readVarint(buf, pos, end)
    const field = Number(tag.value >> 3n)
    const wire = Number(tag.value & 7n)
    if (field === 0) {
      throw new Error('pbbp2 invalid field 0')
    }
    if (wire === 0 && field >= 1 && field <= 4) {
      const v = readVarint(buf, tag.next, end)
      pos = v.next
      if (field === 1) {
        frame.seqId = v.value
      } else if (field === 2) {
        frame.logId = v.value
      } else if (field === 3) {
        frame.service = Number(BigInt.asIntN(32, v.value))
      } else {
        frame.method = Number(BigInt.asIntN(32, v.value))
      }
    } else if (wire === 2 && field >= 5 && field <= 9) {
      const data = readBytes(buf, tag.next, end)
      pos = data.next
      if (field === 5) {
        frame.headers.push(decodeHeader(data.slice))
      } else if (field === 8) {
        frame.payload = Buffer.from(data.slice)
      } else {
        frame[field === 6 ? 'payloadEncoding' : field === 7 ? 'payloadType' : 'logIdNew'] =
          data.slice.toString('utf-8')
      }
    } else {
      pos = skipField(buf, tag.next, end, wire)
    }
  }
  return frame
}

export function applyLarkWsConfig(target: LarkWsTimingConfig, raw: unknown): void {
  const r = asLarkRecord(raw)
  if (!r) {
    return
  }
  const ping = asLarkNumber(r.PingInterval)
  const count = asLarkNumber(r.ReconnectCount)
  const interval = asLarkNumber(r.ReconnectInterval)
  const nonce = asLarkNumber(r.ReconnectNonce)
  if (ping !== undefined && ping > 0) {
    target.pingMs = ping * 1000
  }
  if (count !== undefined && Number.isInteger(count)) {
    target.reconnectCount = count
  }
  if (interval !== undefined && interval >= 0) {
    target.intervalMs = interval * 1000
  }
  if (nonce !== undefined && nonce >= 0) {
    target.nonceMs = nonce * 1000
  }
}

export async function processLarkWsFrame(
  buf: Uint8Array,
  cfg: LarkWsTimingConfig,
  fragments: LarkFragmentMap,
  handlers: LarkWsEventHandlers,
  onWarn?: (msg: string, err: unknown) => void
): Promise<Buffer | null> {
  const frame = decodePbbp2Frame(buf)
  const h = Object.fromEntries(frame.headers.map((entry) => [entry.key, entry.value]))
  if (frame.method === 0) {
    if (h.type === 'pong' && frame.payload && frame.payload.byteLength > 0) {
      try {
        applyLarkWsConfig(cfg, JSON.parse(frame.payload.toString('utf-8')))
      } catch {}
    }
    return null
  }
  if (frame.method !== 1 || h.type !== 'event') {
    return null
  }
  const msgId = h.message_id ?? ''
  const sum = Number(h.sum)
  const seq = Number(h.seq)
  if (
    !msgId ||
    !Number.isInteger(sum) ||
    sum <= 0 ||
    sum > 1024 ||
    !Number.isInteger(seq) ||
    seq < 0 ||
    seq >= sum
  ) {
    throw new Error(`invalid event fragment metadata (sum: ${sum}, seq: ${seq})`)
  }
  const cutoff = Date.now() - 10_000
  for (const [k, v] of fragments) {
    if (v.at < cutoff) {
      fragments.delete(k)
    }
  }
  let data = frame.payload ?? Buffer.alloc(0)
  if (sum > 1) {
    let entry = fragments.get(msgId)
    if (!entry) {
      if (fragments.size >= 64) {
        fragments.clear()
      }
      entry = { chunks: Array.from<Buffer | undefined>({ length: sum }), at: Date.now() }
      fragments.set(msgId, entry)
    } else if (entry.chunks.length !== sum) {
      throw new Error(
        `invalid event fragment metadata (sum: ${sum}, expected: ${entry.chunks.length})`
      )
    }
    entry.chunks[seq] = data
    if (!entry.chunks.every(Boolean)) {
      return null
    }
    fragments.delete(msgId)
    data = Buffer.concat(entry.chunks.filter((c): c is Buffer => c !== undefined))
  }
  const merged = asLarkRecord(JSON.parse(data.toString('utf-8')))
  if (!merged) {
    throw new Error('event payload is not a JSON object')
  }
  const { header: rawHeader, event: rawEvent, ...rest } = merged
  const header = asLarkRecord(rawHeader)
  const event = asLarkRecord(rawEvent)
  const eventType = asLarkString(header?.event_type)
  const resp: { code: number; data?: string } = { code: 200 }
  const startTime = Date.now()
  const handler = eventType && Object.hasOwn(handlers, eventType) ? handlers[eventType] : undefined
  if (handler) {
    try {
      const result = await handler({ ...rest, ...header, ...event })
      if (result !== undefined && result !== null && result !== false && result !== '') {
        resp.data = Buffer.from(JSON.stringify(result), 'utf-8').toString('base64')
      }
    } catch (err) {
      resp.code = 500
      onWarn?.('[lark-ws] event handler failed', err)
    }
  }
  return encodePbbp2Frame({
    ...frame,
    headers: [
      ...frame.headers,
      { key: 'biz_rt', value: String(Math.max(0, Date.now() - startTime)) }
    ],
    payload: Buffer.from(JSON.stringify(resp), 'utf-8')
  })
}
