import { describe, expect, it } from 'vitest'
import {
  keptSuffixMeta,
  streamDeliveryOf,
  TerminalStreamPosition,
  type StreamDelivery
} from './terminal-stream-position'

const PTY = 'pty-1'

function at(startSeq: number, data: string, flags: Partial<StreamDelivery> = {}): StreamDelivery {
  return {
    startSeq,
    endSeq: startSeq + data.length,
    startsAtGround: true,
    boundaryUnknown: false,
    ...flags
  }
}

describe('TerminalStreamPosition', () => {
  it('writes a fresh stream and its exact continuations, split escapes included', () => {
    const position = new TerminalStreamPosition()
    expect(position.admit(PTY, 'ab\x1b[4', at(0, 'ab\x1b[4'))).toBe('ab\x1b[4')
    // The continuation completes ESC[42B; it is contiguous, so its mid-escape start is fine.
    expect(position.admit(PTY, '2Bc', at(5, '2Bc', { startsAtGround: false }))).toBe('2Bc')
  })

  it('skips a delivery that resumes inside an escape after lost bytes', () => {
    const position = new TerminalStreamPosition()
    position.admit(PTY, 'frame', at(0, 'frame'))
    // Bytes 5..17 (`\x1b[H\r\x1b[15C\x1b[`) never reached xterm.
    expect(
      position.admit(PTY, '42B\x1b[K', at(17, '42B\x1b[K', { startsAtGround: false }))
    ).toBeNull()
    expect(position.admit(PTY, 'next', at(24, 'next'))).toBe('\x18next')
  })

  it('re-arms an escape the replay omitted for a chunk cut at its seq (#33766)', () => {
    const position = new TerminalStreamPosition()
    position.anchor(PTY, 100, '')
    const cut = { startsAtGround: false, boundaryUnknown: true, cutEscapeTail: '\x1b[' }
    expect(position.admit(PTY, '>4;2m', at(100, '>4;2m', cut))).toBe('\x1b[>4;2m')
    // Only the delivery at the replay's own seq re-arms.
    expect(position.admit(PTY, '>4;2m', at(105, '>4;2m', cut))).toBe('>4;2m')
  })

  it('continues exactly only where xterm stands, never past a gap or after its own reset', () => {
    const position = new TerminalStreamPosition()
    position.admit(PTY, 'frame', at(0, 'frame'))
    expect(position.continuesExactlyAt(PTY, 5)).toBe(true)
    expect(position.continuesExactlyAt(PTY, 6)).toBe(false)
    expect(position.continuesExactlyAt('pty-2', 5)).toBe(false)
    // A CAN-led reset leaves the parser at ground but off the stream.
    position.invalidate({ grounded: true })
    expect(position.continuesExactlyAt(PTY, 5)).toBe(false)
  })

  it('follows without a gap only from where xterm stands or from an unlocated stream start', () => {
    const fresh = new TerminalStreamPosition()
    expect(fresh.followsWithoutGap(PTY, 0)).toBe(true)
    expect(fresh.followsWithoutGap(PTY, 5)).toBe(false)

    const position = new TerminalStreamPosition()
    position.anchor(PTY, 5)
    expect(position.followsWithoutGap(PTY, 5)).toBe(true)
    // Restarting a stream xterm already parsed would print it twice.
    expect(position.followsWithoutGap(PTY, 0)).toBe(false)
    // A replacement PTY starts its own stream.
    expect(position.followsWithoutGap('pty-2', 0)).toBe(true)
    expect(position.followsWithoutGap('pty-2', 5)).toBe(false)
    // An ended seq domain (exit, a restarted counter) restarts at 0 only.
    position.reset(PTY)
    expect(position.followsWithoutGap(PTY, 0)).toBe(true)
    expect(position.followsWithoutGap(PTY, 5)).toBe(false)
  })

  it('starts another PTY fresh, grounding any escape the previous one left open', () => {
    const position = new TerminalStreamPosition()
    position.anchor(PTY, 100)
    expect(position.admit('pty-2', 'hi', at(40, 'hi'))).toBe('\x18hi')
    const replaced = new TerminalStreamPosition()
    replaced.anchor(PTY, 100)
    // Even the new stream's first byte: xterm may still hold the old stream's escape.
    expect(replaced.admit('pty-2', 'hello', at(0, 'hello'))).toBe('\x18hello')
  })

  it('releases deliveries with an unknown start after a bounded wait, never known mid-escape ones', () => {
    const position = new TerminalStreamPosition()
    position.anchor(PTY, 0)
    let seq = 10
    const next = (flags: Partial<StreamDelivery>): string | null => {
      const delivery = at(seq, 'plain', { startsAtGround: false, ...flags })
      seq += 'plain'.length
      return position.admit(PTY, 'plain', delivery)
    }
    for (let i = 0; i < 10; i++) {
      expect(next({})).toBeNull()
    }
    for (let i = 0; i < 4; i++) {
      expect(next({ boundaryUnknown: true })).toBeNull()
    }
    expect(next({ boundaryUnknown: true })).toBe('\x18plain')
  })

  it('only trusts an overlap with bytes xterm parsed while it is exactly on the stream', () => {
    const position = new TerminalStreamPosition()
    position.anchor(PTY, 100)
    expect(position.admit(PTY, 'abc', at(98, 'abc', { startsAtGround: false }))).toBe('abc')
    position.invalidate()
    expect(position.admit(PTY, '42B', at(95, '42B', { startsAtGround: false }))).toBeNull()
  })
})

describe('streamDeliveryOf', () => {
  it('locates a whole delivery with main boundary flags', () => {
    expect(
      streamDeliveryOf(
        'abc',
        { data: 'abc', seq: 13, rawLength: 5, midEscape: true },
        { seqCountsChars: true }
      )
    ).toEqual({ startSeq: 8, endSeq: 13, startsAtGround: false, boundaryUnknown: false })
  })

  it('never fabricates a position for a suffix of a transformed chunk', () => {
    expect(
      streamDeliveryOf('REST', { data: 'nREST', seq: 130, rawLength: 30 }, { seqCountsChars: true })
    ).toEqual({
      startSeq: undefined,
      endSeq: undefined,
      startsAtGround: false,
      boundaryUnknown: true
    })
  })
})

describe('keptSuffixMeta', () => {
  it('drops the position of a transformed chunk instead of guessing it', () => {
    expect(keptSuffixMeta({ seq: 20, rawLength: 30 }, 10, 4)).toEqual({
      droppedOutput: true,
      midEscape: 'unknown'
    })
  })
})
