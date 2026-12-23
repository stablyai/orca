import { describe, expect, it } from 'vitest'
import { normalizeTerminalChunk } from '../terminal-ansi-normalization'
import { createTerminalLineRing } from './terminal-line-ring'
import { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
import { applyTerminalLineControls } from './terminal-tail-line-controls'
import { hasRowsBelowCursor } from './terminal-tail-rows-below'

// The emoji's two UTF-16 halves sit at columns 4 and 5 (1-based ESC[nG).
const LINE = 'ab\u4e2d\u{1F642} done'

describe('applyTerminalLineControls', () => {
  it('erases the whole emoji when ESC[K lands on either half (#54245)', () => {
    expect(applyTerminalLineControls(`${LINE}\x1b[5G\x1b[K`).text).toBe('ab\u4e2d')
    expect(applyTerminalLineControls(`${LINE}\x1b[4G\x1b[1K`).text).toBe('      done')
  })

  it('blanks the other half of an emoji that a write lands on (#54245)', () => {
    expect(applyTerminalLineControls(`${LINE}\x1b[5Gx`).text).toBe('ab\u4e2d x done')
    expect(applyTerminalLineControls(`${LINE}\x1b[4Gx`).text).toBe('ab\u4e2dx  done')
  })
})

function tailAfter(chunks: string[]): string[] {
  let pendingAnsi = ''
  let tail: Pick<
    ReturnType<typeof appendNormalizedToTailBuffer>,
    'lines' | 'partialLine' | 'redrawCursor'
  > = {
    lines: createTerminalLineRing({ trackSentinels: true }),
    partialLine: '',
    redrawCursor: null
  }
  for (const chunk of chunks) {
    const hasRowsBelow = hasRowsBelowCursor(tail.redrawCursor)
    const normalized = normalizeTerminalChunk(chunk, pendingAnsi, hasRowsBelow)
    pendingAnsi = normalized.pendingAnsi
    tail = appendNormalizedToTailBuffer(
      tail.lines,
      tail.partialLine,
      normalized.text,
      tail.redrawCursor,
      normalized.hasVerticalControl
    )
  }
  return [...tail.lines.toArray(), tail.partialLine]
}

describe('appendNormalizedToTailBuffer', () => {
  it('keeps the rows around one that progress rewrites in place, for any chunk split', () => {
    const frame = (step: string): string => `\x1b[3A\r\x1b[2Kbuild:${step}\r\x1b[3B`
    const output = `install\r\nbuild\r\nlint\r\ntest\r\n${frame('1/2')}${frame('2/2')}done`
    const expected = ['install', 'build:2/2', 'lint', 'test', 'done']

    expect(tailAfter(Array.from(output))).toEqual(expected)
    for (let split = 0; split <= output.length; split += 1) {
      expect(tailAfter([output.slice(0, split), output.slice(split)])).toEqual(expected)
    }
  })
})
