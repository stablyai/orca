import { describe, expect, it } from 'vitest'
import { splitBridgeReply } from '../protocol/bridge-reply-chunking'
import { computerTagBytes, readComputerFrame, tagComputerFrame } from './computer-frames'

describe('computer frames', () => {
  it.each(['host-1', 'a b/ü@\n{', '%0A'])('round-trips a frame for %j', (hostId) => {
    const frame = '{"type":"reply","text":"line\\nnext"}'
    expect(readComputerFrame(tagComputerFrame(hostId, frame))).toEqual({ hostId, frame })
  })

  it("leaves the document's own frames alone and refuses a tag that names no computer", () => {
    expect(readComputerFrame('{"type":"init"}')).toBeNull()
    for (const damaged of ['@', '@host', '@\n{}', '@%E0%A4%A\n{}']) {
      expect(readComputerFrame(damaged)).toBe('malformed')
    }
  })

  it.each(['x', 'é', '\u{1f980}', '"'])(
    'leaves room for the tag in a reply split over %j',
    (unit) => {
      const hostId = 'host-1798066108666'
      const payload = { id: 'r', ok: true as const, result: unit.repeat(900_000) }
      const split = splitBridgeReply('r', payload, computerTagBytes(hostId))
      const sizes = split.ok
        ? split.frames.map((frame) => Buffer.byteLength(tagComputerFrame(hostId, frame)))
        : []
      expect(sizes.length).toBeGreaterThan(1)
      // Native refuses a frame over 640 KiB, and the whole reply with it.
      expect(Math.max(...sizes)).toBeLessThanOrEqual(640 * 1024)
    }
  )
})
