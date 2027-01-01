import { describe, expect, it } from 'vitest'
import { normalizeTerminalChunk } from '../terminal-ansi-normalization'
import { createTerminalLineRing } from './terminal-line-ring'
import { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
import { hasRowsBelowCursor } from './terminal-tail-rows-below'

function tailAfter(chunks: string[], columns?: number): { rows: string[]; completed: string[] } {
  const completed: string[] = []
  let pendingAnsi = ''
  let tail: Pick<
    ReturnType<typeof appendNormalizedToTailBuffer>,
    'lines' | 'partialLine' | 'redrawCursor' | 'newlyCompletedLines'
  > = {
    lines: createTerminalLineRing({ trackSentinels: true }),
    partialLine: '',
    redrawCursor: null,
    newlyCompletedLines: []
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
      normalized.hasVerticalControl,
      false,
      undefined,
      columns
    )
    completed.push(...tail.newlyCompletedLines)
  }
  return { rows: [...tail.lines.toArray(), tail.partialLine], completed }
}

describe('appendNormalizedToTailBuffer', () => {
  it('keeps the rows around one that progress rewrites in place, for any chunk split', () => {
    const frame = (step: string): string => `\x1b[3A\r\x1b[2Kbuild:${step}\r\x1b[3B`
    const output = `install\r\nbuild\r\nlint\r\ntest\r\n${frame('1/2')}${frame('2/2')}done`
    const expected = ['install', 'build:2/2', 'lint', 'test', 'done']

    expect(tailAfter(Array.from(output)).rows).toEqual(expected)
    for (let split = 0; split <= output.length; split += 1) {
      expect(tailAfter([output.slice(0, split), output.slice(split)]).rows).toEqual(expected)
    }
  })

  it('reports a rewritten row as completed when the cursor moves down off it', () => {
    const output = 'build\r\nlint\r\n\x1b[2A\r\x1b[2Kbuild failed\x1b[2B\rdone\r\n'

    for (let split = 0; split <= output.length; split += 1) {
      expect(tailAfter([output.slice(0, split), output.slice(split)]).completed).toEqual([
        'build',
        'lint',
        'build failed',
        'done'
      ])
    }
  })

  it('drops the rows below only when the row above them really wraps', () => {
    const rowsAfter = (text: string): string[] =>
      tailAfter([`a\r\nold\r\n\x1b[2A\r${text}\x1b[2B\r`], 5).rows

    expect(rowsAfter('e\u0301'.repeat(5))).toEqual(['e\u0301'.repeat(5), 'old', ''])
    expect(rowsAfter(' '.repeat(6))).not.toContain('old')
  })
})
