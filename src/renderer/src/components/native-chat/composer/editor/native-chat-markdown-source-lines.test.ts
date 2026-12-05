import { describe, expect, it } from 'vitest'
import { markdownLineContinuation } from './native-chat-markdown-source-lines'

describe('markdownLineContinuation', () => {
  it('continues a numbered list with the next number', () => {
    expect(markdownLineContinuation(['1. one', '2. two', '3. three'], 2)).toEqual({
      kind: 'insertLines',
      lines: ['4. '],
      caretLine: 0
    })
  })

  it('keeps the indent and bullet of a bulleted item', () => {
    expect(markdownLineContinuation(['  * nested'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['  * '],
      caretLine: 0
    })
  })

  it('clears the marker of an empty item instead of adding one', () => {
    expect(markdownLineContinuation(['- '], 0)).toEqual({ kind: 'clearMarker' })
  })

  it('adds a separator row and an empty body row under a new table header', () => {
    expect(markdownLineContinuation(['| a | b |'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['| --- | --- |', '|   |   |'],
      caretLine: 1
    })
  })

  it('continues a table after a shorter separator with one hyphen per cell', () => {
    expect(markdownLineContinuation(['| a | b |', '| -- | -- |'], 1)).toEqual({
      kind: 'insertLines',
      lines: ['|   |   |'],
      caretLine: 0
    })
  })

  it('adds an empty body row under a table separator', () => {
    expect(markdownLineContinuation(['| a | b |', '| --- | --- |'], 1)).toEqual({
      kind: 'insertLines',
      lines: ['|   |   |'],
      caretLine: 0
    })
  })

  it('closes an open code fence below its opening line', () => {
    expect(markdownLineContinuation(['```cpp'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['', '```'],
      caretLine: 0
    })
  })

  it('leaves plain text and closed fences to the default newline', () => {
    expect(markdownLineContinuation(['hello'], 0)).toEqual({ kind: 'none' })
    expect(markdownLineContinuation(['```', 'x', '```'], 2)).toEqual({ kind: 'none' })
  })

  it('does not count an escaped pipe as a cell delimiter', () => {
    expect(markdownLineContinuation(['| a \\| b | c |'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['| --- | --- |', '|   |   |'],
      caretLine: 1
    })
  })

  it('counts a pipe after an escaped backslash as a delimiter', () => {
    expect(markdownLineContinuation(['| a\\\\| b | c |'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['| --- | --- | --- |', '|   |   |   |'],
      caretLine: 1
    })
  })

  it('does not open a fence on an inline code span', () => {
    expect(markdownLineContinuation(['```literal```'], 0)).toEqual({ kind: 'none' })
  })

  it('does not close a fence with a closer indented four spaces', () => {
    expect(markdownLineContinuation(['```', '    ```', '- literal'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['', '```'],
      caretLine: 0
    })
  })

  it('does not treat fence-like text inside code as a closing fence', () => {
    expect(markdownLineContinuation(['```', '```not-a-close', '- literal'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['', '```'],
      caretLine: 0
    })
  })

  it('closes a longer fence with the same number of backticks', () => {
    expect(markdownLineContinuation(['````markdown'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['', '````'],
      caretLine: 0
    })
  })

  it('clears a whitespace-only list item as empty', () => {
    expect(markdownLineContinuation(['-   '], 0)).toEqual({ kind: 'clearMarker' })
  })
})
