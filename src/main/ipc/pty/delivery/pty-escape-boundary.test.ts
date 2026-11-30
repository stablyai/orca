import { beforeEach, describe, expect, it } from 'vitest'
import {
  _resetPtyEscapeBoundaryForTest,
  advanceEscapeBoundary,
  advancePtyEscapeBoundary,
  escapeBoundaryFields,
  markPtyEscapeBoundaryUnknown,
  type PtyEscapeBoundary
} from './pty-escape-boundary'
import {
  advancePartialEscapeTailWithState,
  GROUND_PARTIAL_ESCAPE_TAIL_STATE
} from '../../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'

function runDirect(
  chunks: readonly string[],
  gapBeforeIndex?: number
): { midEscape?: true | 'unknown' }[] {
  _resetPtyEscapeBoundaryForTest()
  const out: { midEscape?: true | 'unknown' }[] = []
  for (let i = 0; i < chunks.length; i += 1) {
    if (gapBeforeIndex === i) {
      markPtyEscapeBoundaryUnknown('direct')
    }
    out.push(escapeBoundaryFields(advancePtyEscapeBoundary('direct', chunks[i])))
  }
  return out
}

function runWithPreScanned(
  chunks: readonly string[],
  gapBeforeIndex?: number
): { midEscape?: true | 'unknown' }[] {
  _resetPtyEscapeBoundaryForTest()
  let prev = GROUND_PARTIAL_ESCAPE_TAIL_STATE
  const out: { midEscape?: true | 'unknown' }[] = []
  for (let i = 0; i < chunks.length; i += 1) {
    if (gapBeforeIndex === i) {
      markPtyEscapeBoundaryUnknown('shared')
      prev = GROUND_PARTIAL_ESCAPE_TAIL_STATE
    }
    const next = advancePartialEscapeTailWithState(prev.tail, chunks[i])
    const boundary = advancePtyEscapeBoundary('shared', chunks[i], {
      beforeStatePrefix: prev.statePrefix,
      afterStatePrefix: next.statePrefix
    })
    prev = next
    out.push(escapeBoundaryFields(boundary))
  }
  return out
}

describe('pty-escape-boundary pre-scanned equivalence', () => {
  beforeEach(() => {
    _resetPtyEscapeBoundaryForTest()
  })

  it('produces identical midEscape fields across normal chunks, split escapes, C1 controls, and data gaps', () => {
    const streams: { chunks: string[]; gapBefore?: number }[] = [
      {
        chunks: [
          '\x1b[32mINFO\x1b[0m line 1\r\n',
          '\x1b[38;2;255;',
          '128;0mcolored\x1b[0m',
          '\x1b]0;title',
          '\x1b',
          '\\after'
        ]
      },
      {
        chunks: ['plain', '\u009b31m', 'still-unknown', '\x1b[0mresync', 'ground']
      },
      {
        chunks: ['before-gap\x1b[3', 'after-gap-no-esc', 'more-unknown', '\x18aborted', 'ground'],
        gapBefore: 1
      },
      {
        chunks: ['\x1bPqpart', 'still-dcs\x1b', '\\done', '\x1b[?2026', 'hframe\x1b[?2026l']
      }
    ]

    for (const { chunks, gapBefore } of streams) {
      expect(runWithPreScanned(chunks, gapBefore)).toEqual(runDirect(chunks, gapBefore))
    }

    // Hardcoded contract check for C1 unknown -> ESC resync and split CSI midEscape.
    expect(runWithPreScanned(['a\x1b[3', '1m', '\u009b1m', 'x', '\x1b[0m', 'ok'])).toEqual([
      {},
      { midEscape: true },
      {},
      { midEscape: 'unknown' },
      { midEscape: 'unknown' },
      {}
    ])
  })

  it('matches advanceEscapeBoundary on every 1-byte split of mixed escapes and C1 bytes', () => {
    const payload = 'hi\x1b[31mred\x1b]0;t\x07\u009b0m\x1b[0m\x1bP1q\x1b\\end'
    const bytes = [...payload]
    let direct: PtyEscapeBoundary = ''
    let prev = GROUND_PARTIAL_ESCAPE_TAIL_STATE
    for (const byte of bytes) {
      const next = advancePartialEscapeTailWithState(prev.tail, byte)
      const sharedBefore = advancePtyEscapeBoundary('byte-test', byte, {
        beforeStatePrefix: prev.statePrefix,
        afterStatePrefix: next.statePrefix
      })
      expect(escapeBoundaryFields(sharedBefore)).toEqual(escapeBoundaryFields(direct))
      direct = advanceEscapeBoundary(direct, byte)
      prev = next
    }
  })
})
