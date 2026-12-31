import { expect, it } from 'vitest'
import { getPrCommentCodeContext } from './pr-comment-code-context'

const contextAt = (source: string, line: number) =>
  getPrCommentCodeContext({
    source,
    line,
    startLine: null,
    contextBefore: 1,
    contextAfter: 3,
    fallbackLines: 3,
    maxBlockLines: 20
  })

it.each(['a\nb\nc\n', 'a\r\nb\r\nc\r\n'])(
  'does not add a phantom line after the final newline of %j',
  (source) => {
    // Why: the trailing newline used to count as a fourth, empty line that expansion then showed.
    const context = contextAt(source, 3)
    expect(context?.totalLines).toBe(3)
    expect(context?.selectedLines).toEqual(['b', 'c'])
    expect(context?.canExpandBelow).toBe(false)
  }
)

it('still counts the last line of a file without a final newline', () => {
  expect(contextAt('a\nb\nc', 3)?.totalLines).toBe(3)
})
