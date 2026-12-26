import { describe, expect, it } from 'vitest'
import { normalizeTerminalChunk } from '../terminal-ansi-normalization'
import { createTerminalLineRing } from './terminal-line-ring'
import { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
import { hasRowsBelowCursor } from './terminal-tail-rows-below'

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
