import { beforeEach, describe, expect, it } from 'vitest'
import {
  _resetPtyEscapeBoundaryForTest,
  advancePtyEscapeBoundary,
  escapeBoundaryFields,
  markPtyEscapeBoundaryUnknown,
  type PtyEscapeBoundary
} from './pty-escape-boundary'
import {
  advancePartialEscapeTail,
  advancePartialEscapeTailWithState,
  advanceTerminalEscapeBoundary,
  GROUND_PARTIAL_ESCAPE_TAIL_STATE
} from '../../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import { TerminalOscCwdTitleScanner } from '../../../daemon/emulation/terminal-osc-cwd-title-scanner'
import { preScanPtyChunkOscTitles } from '../../../runtime/terminal/output/pty-chunk-osc-title-prescan'

function legacyFirstResyncIndex(data: string): number {
  for (let i = 0; i < data.length; i += 1) {
    const code = data.charCodeAt(i)
    if (code === 0x1b || code === 0x18 || code === 0x1a) {
      return i
    }
  }
  return -1
}

function legacyLastC1Index(data: string): number {
  for (let i = data.length - 1; i >= 0; i -= 1) {
    const code = data.charCodeAt(i)
    if (code >= 0x80 && code <= 0x9f) {
      return i
    }
  }
  return -1
}

/** Exact pre-optimization escape-boundary fold copied as a differential oracle. */
function legacyAdvanceEscapeBoundary(before: PtyEscapeBoundary, data: string): PtyEscapeBoundary {
  const lastC1 = legacyLastC1Index(data)
  if (lastC1 !== -1) {
    return legacyAdvanceEscapeBoundary(null, data.slice(lastC1 + 1))
  }
  if (before !== null) {
    return advanceTerminalEscapeBoundary(before, data)
  }
  const resync = legacyFirstResyncIndex(data)
  return resync === -1 ? null : advanceTerminalEscapeBoundary('', data.slice(resync))
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const ESCAPE_TOKENS = [
  '\x1b[32mINFO\x1b[0m line\r\n',
  '\x1b[38;2;255;128;0mrgb\x1b[0m',
  '\x1b]0;agent ⠋ step\x07',
  '\x1b]2;st title\x1b\\',
  '\x1b]7;file:///tmp/workspace\x07',
  '\x1b]7;file:///tmp/other\x1b\\',
  '\x1b]8;;https://example.com\x07link\x1b]8;;\x07',
  '\x1b]133;C\x07',
  '\x1bPqpayload\x1b\\',
  '\x1b[?2026h\r\x1b[2Kframe\x1b[?2026l',
  '\x18',
  '\x1a',
  '\u009b31m',
  '\u009c',
  '\u009d0;c1\x07',
  'plain text\r\n'
]

function randomChunks(rand: () => number, tokens: readonly string[], count: number): string[] {
  let stream = ''
  for (let i = 0; i < count; i += 1) {
    stream += tokens[Math.floor(rand() * tokens.length)]
  }
  const chunks: string[] = []
  let pos = 0
  while (pos < stream.length) {
    const size = rand() < 0.6 ? 1 + Math.floor(rand() * 4) : 5 + Math.floor(rand() * 20)
    chunks.push(stream.slice(pos, pos + size))
    pos += size
  }
  return chunks
}

describe('shared escape-boundary and OSC title pre-scan old-vs-new equivalence', () => {
  beforeEach(() => {
    _resetPtyEscapeBoundaryForTest()
  })

  it('matches legacyAdvanceEscapeBoundary and advancePartialEscapeTail across random splits, C1 bytes, and data gaps', () => {
    const rand = mulberry32(0x53428_20)
    for (let trial = 0; trial < 80; trial += 1) {
      _resetPtyEscapeBoundaryForTest()
      const chunks = randomChunks(rand, ESCAPE_TOKENS, 22)
      const gapAt = rand() < 0.5 ? Math.floor(rand() * chunks.length) : -1
      let legacyBoundary: PtyEscapeBoundary = ''
      let legacyTail = ''
      let prev = GROUND_PARTIAL_ESCAPE_TAIL_STATE

      for (let i = 0; i < chunks.length; i += 1) {
        if (i === gapAt) {
          markPtyEscapeBoundaryUnknown('pty-diff')
          legacyBoundary = null
          legacyTail = ''
          prev = GROUND_PARTIAL_ESCAPE_TAIL_STATE
        }
        const chunk = chunks[i]
        const next = advancePartialEscapeTailWithState(prev.tail, chunk)
        const gotBoundary = advancePtyEscapeBoundary('pty-diff', chunk, {
          beforeStatePrefix: prev.statePrefix,
          afterStatePrefix: next.statePrefix
        })
        expect(escapeBoundaryFields(gotBoundary)).toEqual(escapeBoundaryFields(legacyBoundary))
        legacyBoundary = legacyAdvanceEscapeBoundary(legacyBoundary, chunk)

        legacyTail = advancePartialEscapeTail(legacyTail, chunk)
        expect(next.tail).toBe(legacyTail)
        prev = next
      }
    }
  })

  it('matches TerminalOscCwdTitleScanner.scan across randomized OSC BEL/ST titles, OSC 7, and split escapes', () => {
    const rand = mulberry32(0x53428_21)
    const oscTokens = ESCAPE_TOKENS.filter((t) => {
      const first = t.charCodeAt(0)
      return first < 0x80 || first > 0x9f
    })
    for (let trial = 0; trial < 80; trial += 1) {
      const chunks = randomChunks(rand, oscTokens, 24)
      const legacy = new TerminalOscCwdTitleScanner()
      const shared = new TerminalOscCwdTitleScanner()
      let titleTail: string | undefined

      for (const chunk of chunks) {
        legacy.scan(chunk)
        const pre = preScanPtyChunkOscTitles(chunk, chunk, titleTail)
        titleTail = pre.nextTitleScanTail.length > 0 ? pre.nextTitleScanTail : undefined
        shared.scanOrApplyPreScanned(chunk, pre.headlessOscTitle)
        expect(shared.lastTitle).toBe(legacy.lastTitle)
        expect(shared.cwd).toBe(legacy.cwd)
      }
    }
  })
})
