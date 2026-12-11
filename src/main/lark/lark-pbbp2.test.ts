import { describe, expect, it, vi } from 'vitest'
import {
  applyLarkWsConfig,
  decodePbbp2Frame,
  defaultLarkWsConfig,
  encodePbbp2Frame,
  processLarkWsFrame,
  type LarkFragmentMap,
  type Pbbp2Frame
} from './lark-pbbp2'

describe('lark-pbbp2 codec', () => {
  it('round-trips full frames including 64-bit uint64 IDs and negative int32 values', () => {
    const original: Pbbp2Frame = {
      seqId: 0xffff_ffff_ffff_ffffn,
      logId: (1n << 62n) + 987_654_321n,
      service: -42,
      method: 1,
      headers: [
        { key: 'type', value: 'event' },
        { key: 'message_id', value: 'msg_unicode_中文_🚀' },
        { key: 'sum', value: '1' },
        { key: 'seq', value: '0' }
      ],
      payloadEncoding: 'utf8',
      payloadType: 'json',
      payload: Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff]),
      logIdNew: 'log_new_123'
    }

    const decoded = decodePbbp2Frame(encodePbbp2Frame(original))
    expect(decoded).toEqual(original)
    expect(decoded.seqId).toBe(0xffff_ffff_ffff_ffffn)
    expect(decoded.logId).toBe((1n << 62n) + 987_654_321n)
    expect(decoded.service).toBe(-42)
  })

  it('matches hand-built protobuf wire bytes independent of our encoder', () => {
    // Field 1=1, 2=2, 3=3, 4=1, 5={1:"type", 2:"ping"}, 6="utf8", 7="json", 8="ab", 9="x".
    const hex = '08011002180320012a0c0a0474797065120470696e673204757466383a046a736f6e420261624a0178'
    const expected: Pbbp2Frame = {
      seqId: 1n,
      logId: 2n,
      service: 3,
      method: 1,
      headers: [{ key: 'type', value: 'ping' }],
      payloadEncoding: 'utf8',
      payloadType: 'json',
      payload: Buffer.from('ab', 'utf-8'),
      logIdNew: 'x'
    }

    expect(encodePbbp2Frame(expected).toString('hex')).toBe(hex)
    expect(decodePbbp2Frame(Buffer.from(hex, 'hex'))).toEqual(expected)

    // Negative int32 (-1) encodes as 10-byte sign-extended two's-complement varint on field 3 (tag 0x18).
    const negBytes = encodePbbp2Frame({ seqId: 0n, logId: 0n, service: -1, method: 0, headers: [] })
    expect(negBytes.toString('hex')).toBe('0800100018ffffffffffffffffff012000')
    expect(decodePbbp2Frame(negBytes).service).toBe(-1)
  })

  it('skips unknown future fields of wire types 0, 1, 2, and 5 inside Frame and Header', () => {
    const base = encodePbbp2Frame({
      seqId: 7n,
      logId: 9n,
      service: 1,
      method: 0,
      headers: [{ key: 'type', value: 'ping' }]
    })
    // Unknown fields: field 15 wire 0, field 16 wire 1 (fixed64), field 17 wire 2 (bytes), field 18 wire 5 (fixed32).
    const unknownFields = Buffer.from([
      0x78, 0x96, 0x01, 0x81, 0x01, 1, 2, 3, 4, 5, 6, 7, 8, 0x8a, 0x01, 0x03, 0x61, 0x62, 0x63,
      0x95, 0x01, 9, 10, 11, 12
    ])
    const headerWithUnknown = Buffer.from([
      0x0a,
      0x01,
      0x6b, // key = "k"
      0x48,
      0x05, // unknown field 9, varint 5
      0x12,
      0x01,
      0x76 // value = "v"
    ])
    const extraHeaderField = Buffer.concat([
      Buffer.from([0x2a, headerWithUnknown.length]),
      headerWithUnknown
    ])

    const decoded = decodePbbp2Frame(Buffer.concat([base, unknownFields, extraHeaderField]))
    expect(decoded.seqId).toBe(7n)
    expect(decoded.logId).toBe(9n)
    expect(decoded.headers).toEqual([
      { key: 'type', value: 'ping' },
      { key: 'k', value: 'v' }
    ])
  })

  it('rejects malformed frames with bounds, varint, and wire-type errors', () => {
    const malformedCases: [string, Buffer][] = [
      ['empty buffer (missing required fields)', Buffer.alloc(0)],
      ['missing required method field', Buffer.from([0x08, 0x01, 0x10, 0x01, 0x18, 0x01])],
      [
        'embedded Header missing required value',
        Buffer.from([0x08, 0x00, 0x10, 0x00, 0x18, 0x00, 0x20, 0x00, 0x2a, 0x03, 0x0a, 0x01, 0x6b])
      ],
      ['field number 0 tag', Buffer.from([0x00, 0x01])],
      ['truncated varint', Buffer.from([0x08, 0x80])],
      [
        'varint longer than 10 bytes',
        Buffer.from([0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01])
      ],
      [
        'varint overflowing 64 bits on 10th byte',
        Buffer.from([0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02])
      ],
      ['unsupported wire type 3 (start group)', Buffer.from([0x7b])],
      ['unsupported wire type 6', Buffer.from([0x7e])],
      [
        'length-delimited field exceeding frame bounds',
        Buffer.from([0x08, 0x00, 0x10, 0x00, 0x18, 0x00, 0x20, 0x00, 0x42, 0x20, 0x01, 0x02])
      ],
      [
        'huge 64-bit length varint exceeding bounds',
        Buffer.from([0x42, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01])
      ],
      ['truncated fixed64 unknown field', Buffer.from([0x81, 0x01, 1, 2, 3])],
      ['truncated fixed32 unknown field', Buffer.from([0x95, 0x01, 1, 2])]
    ]

    for (const [label, buf] of malformedCases) {
      expect(() => decodePbbp2Frame(buf), label).toThrow(/pbbp2/)
    }
  })

  it('updates config from pong, rejects delays overflowing Node setTimeout, and sweeps stale fragments on pong', async () => {
    const cfg = defaultLarkWsConfig()
    cfg.pingMs = 50
    const fragments: LarkFragmentMap = new Map([
      ['stale_msg', { chunks: [Buffer.from('{'), undefined], at: Date.now() - 20_000 }]
    ])
    const pongFrame = encodePbbp2Frame({
      seqId: 0n,
      logId: 0n,
      service: 1,
      method: 0,
      headers: [{ key: 'type', value: 'pong' }],
      payload: Buffer.from(
        JSON.stringify({
          PingInterval: 0.03,
          ReconnectCount: 4,
          ReconnectInterval: 0,
          ReconnectNonce: 0
        })
      )
    })
    await processLarkWsFrame(pongFrame, cfg, fragments, {})
    expect(cfg).toEqual({ pingMs: 30, reconnectCount: 4, intervalMs: 0, nonceMs: 0 })
    expect(fragments.has('stale_msg')).toBe(false)

    // Out-of-range delays (> 2_147_483_647 ms) must keep previous values rather than overflowing setTimeout.
    applyLarkWsConfig(cfg, {
      PingInterval: 2_147_484,
      ReconnectInterval: 2_147_484,
      ReconnectNonce: 2_147_484
    })
    expect(cfg).toEqual({ pingMs: 30, reconnectCount: 4, intervalMs: 0, nonceMs: 0 })
  })

  it('evicts only the oldest fragment entry at cap 64 and dispatches v1 envelopes by event.type', async () => {
    const cfg = defaultLarkWsConfig()
    const fragments: LarkFragmentMap = new Map()
    for (let i = 0; i < 65; i += 1) {
      const chunk0 = encodePbbp2Frame({
        seqId: BigInt(i),
        logId: BigInt(i),
        service: 1,
        method: 1,
        headers: [
          { key: 'type', value: 'event' },
          { key: 'message_id', value: `m_${i}` },
          { key: 'sum', value: '2' },
          { key: 'seq', value: '0' }
        ],
        payload: Buffer.from('{"token":"t","event":')
      })
      expect(await processLarkWsFrame(chunk0, cfg, fragments, {})).toBeNull()
    }
    expect(fragments.size).toBe(64)
    expect(fragments.has('m_0')).toBe(false)
    expect(fragments.has('m_1')).toBe(true)

    // Completing m_1 with a v1 envelope (no schema) dispatches to event.type and returns 200 ACK.
    const onV1 = vi.fn()
    const chunk1 = encodePbbp2Frame({
      seqId: 1n,
      logId: 1n,
      service: 1,
      method: 1,
      headers: [
        { key: 'type', value: 'event' },
        { key: 'message_id', value: 'm_1' },
        { key: 'sum', value: '2' },
        { key: 'seq', value: '1' }
      ],
      payload: Buffer.from('{"type":"app_open","app_id":"cli_123"}}')
    })
    const ack = await processLarkWsFrame(chunk1, cfg, fragments, { app_open: onV1 })
    expect(ack).not.toBeNull()
    expect(onV1).toHaveBeenCalledWith({ type: 'app_open', app_id: 'cli_123', token: 't' })
  })
})
