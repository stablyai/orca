import { describe, expect, it } from 'vitest'
import { decodePbbp2Frame, encodePbbp2Frame, type Pbbp2Frame } from './lark-pbbp2'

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
      payload: Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff]),
      logIdNew: 'log_new_123'
    }

    const decoded = decodePbbp2Frame(encodePbbp2Frame(original))
    expect(decoded).toEqual(original)
    expect(decoded.seqId).toBe(0xffff_ffff_ffff_ffffn)
    expect(decoded.logId).toBe((1n << 62n) + 987_654_321n)
    expect(decoded.service).toBe(-42)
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
})
