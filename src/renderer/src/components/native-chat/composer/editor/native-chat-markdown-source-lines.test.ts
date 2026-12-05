import { describe, expect, it } from 'vitest'
import { listItemIndent, markdownLineContinuation } from './native-chat-markdown-source-lines'

describe('markdownLineContinuation', () => {
  it('continues a numbered list with the next number', () => {
    expect(markdownLineContinuation(['1. one', '2. two', '3. three'], 2)).toEqual({
      kind: 'insertLines',
      lines: ['4. '],
      caretLine: 0,
      caretColumn: 3
    })
  })

  it('keeps the indent and bullet of a bulleted item', () => {
    expect(markdownLineContinuation(['  * nested'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['  * '],
      caretLine: 0,
      caretColumn: 4
    })
  })

  it('clears the marker of an empty item instead of adding one', () => {
    expect(markdownLineContinuation(['- '], 0)).toEqual({ kind: 'clearMarker' })
  })

  it('continues a list item that holds only a reference pill instead of clearing it', () => {
    expect(markdownLineContinuation(['- '], 0, true)).toEqual({
      kind: 'insertLines',
      lines: ['- '],
      caretLine: 0,
      caretColumn: 2
    })
  })

  it('adds a separator row and an empty body row under a new table header', () => {
    expect(markdownLineContinuation(['| a | b |'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['| --- | --- |', '|   |   |'],
      caretLine: 1,
      caretColumn: 2
    })
  })

  it('continues a table after a shorter separator with one hyphen per cell', () => {
    expect(markdownLineContinuation(['| a | b |', '| -- | -- |'], 1)).toEqual({
      kind: 'insertLines',
      lines: ['|   |   |'],
      caretLine: 0,
      caretColumn: 2
    })
  })

  it('adds an empty body row under a table separator', () => {
    expect(markdownLineContinuation(['| a | b |', '| --- | --- |'], 1)).toEqual({
      kind: 'insertLines',
      lines: ['|   |   |'],
      caretLine: 0,
      caretColumn: 2
    })
  })

  it('closes an open code fence below its opening line', () => {
    expect(markdownLineContinuation(['```cpp'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['', '```'],
      caretLine: 0,
      caretColumn: 0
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
      caretLine: 1,
      caretColumn: 2
    })
  })

  it('counts a pipe after an escaped backslash as a delimiter', () => {
    expect(markdownLineContinuation(['| a\\\\| b | c |'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['| --- | --- | --- |', '|   |   |   |'],
      caretLine: 1,
      caretColumn: 2
    })
  })

  it('does not open a fence on an inline code span', () => {
    expect(markdownLineContinuation(['```literal```'], 0)).toEqual({ kind: 'none' })
  })

  it('does not close a fence with a closer indented four spaces', () => {
    expect(markdownLineContinuation(['```', '    ```', '- literal'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['', '```'],
      caretLine: 0,
      caretColumn: 0
    })
  })

  it('does not treat fence-like text inside code as a closing fence', () => {
    expect(markdownLineContinuation(['```', '```not-a-close', '- literal'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['', '```'],
      caretLine: 0,
      caretColumn: 0
    })
  })

  it('closes a longer fence with the same number of backticks', () => {
    expect(markdownLineContinuation(['````markdown'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['', '````'],
      caretLine: 0,
      caretColumn: 0
    })
  })

  it('clears a whitespace-only list item as empty', () => {
    expect(markdownLineContinuation(['-   '], 0)).toEqual({ kind: 'clearMarker' })
  })

  it('treats a spaced thematic break as a rule, not an empty list item', () => {
    expect(markdownLineContinuation(['- - -'], 0)).toEqual({ kind: 'none' })
    expect(markdownLineContinuation(['* * *'], 0)).toEqual({ kind: 'none' })
  })
})

describe('listItemIndent', () => {
  it('indents a list item by four spaces', () => {
    expect(listItemIndent(['- one'], 0, 'in')).toEqual({ insert: '    ', remove: '' })
  })

  it('outdents by up to four leading spaces', () => {
    expect(listItemIndent(['      - deep'], 0, 'out')).toEqual({ insert: '', remove: '    ' })
    expect(listItemIndent(['  - two'], 0, 'out')).toEqual({ insert: '', remove: '  ' })
  })

  it('outdents a tab-indented item by one tab', () => {
    expect(listItemIndent(['- parent', '\t- child'], 1, 'out')).toEqual({
      insert: '',
      remove: '\t'
    })
  })

  it('removes nothing for an unindented item moved out', () => {
    expect(listItemIndent(['- one'], 0, 'out')).toEqual({ insert: '', remove: '' })
  })

  it('leaves lines that are not list items alone', () => {
    expect(listItemIndent(['hello'], 0, 'in')).toBeNull()
    expect(listItemIndent(['```', '- literal', '```'], 1, 'in')).toBeNull()
  })

  it('does not indent a spaced thematic break', () => {
    expect(listItemIndent(['- - -'], 0, 'in')).toBeNull()
  })
})

describe('markdown source line classification', () => {
  it('closes a tilde fence with a tilde fence', () => {
    expect(markdownLineContinuation(['~~~ts'], 0)).toEqual({
      kind: 'insertLines',
      lines: ['', '~~~'],
      caretLine: 0,
      caretColumn: 0
    })
  })

  it('keeps list-looking text inside a tilde fence as code', () => {
    expect(markdownLineContinuation(['~~~', '- literal', '~~~'], 1)).toEqual({ kind: 'none' })
  })

  it('continues a table whose rows have no outer pipes', () => {
    expect(markdownLineContinuation(['a | b', '-- | --', 'x | y'], 2)).toEqual({
      kind: 'insertLines',
      lines: ['|   |   |'],
      caretLine: 0,
      caretColumn: 2
    })
  })

  it('leaves a bare header that already has a delimiter below it alone', () => {
    expect(markdownLineContinuation(['a | b', '-- | --'], 0)).toEqual({ kind: 'none' })
  })

  it('keeps table context across a body row that has no pipe', () => {
    expect(markdownLineContinuation(['a | b', '-- | --', 'only first cell', 'x | y'], 3)).toEqual({
      kind: 'insertLines',
      lines: ['|   |   |'],
      caretLine: 0,
      caretColumn: 2
    })
  })

  it('ends a table at a blockquote or a thematic break', () => {
    expect(markdownLineContinuation(['a | b', '-- | --', '> quote'], 2)).toEqual({ kind: 'none' })
    expect(markdownLineContinuation(['a | b', '-- | --', '---'], 2)).toEqual({ kind: 'none' })
  })

  it('ends a table at a blank line', () => {
    expect(markdownLineContinuation(['a | b', '-- | --', '', 'x'], 3)).toEqual({ kind: 'none' })
  })

  it('gives a new row under a ragged body row the header column count', () => {
    expect(markdownLineContinuation(['a | b', '-- | --', 'only first cell'], 2)).toEqual({
      kind: 'insertLines',
      lines: ['|   |   |'],
      caretLine: 0,
      caretColumn: 2
    })
  })

  it('does not start a table from a blockquote that has a pipe', () => {
    expect(markdownLineContinuation(['a | b', '-- | --', '> quote | x', '-- | --'], 2)).toEqual({
      kind: 'none'
    })
  })

  it('does not start a table when the header and delimiter cell counts differ', () => {
    expect(markdownLineContinuation(['a | b', '--- | --- | ---'], 0)).toEqual({ kind: 'none' })
    expect(markdownLineContinuation(['a | b', '--- | --- | ---'], 1)).toEqual({ kind: 'none' })
  })
})

describe('thematic breaks with tabs', () => {
  it('reads a rule with tabs between markers as a rule, not a list item', () => {
    expect(markdownLineContinuation(['- \t- \t-'], 0)).toEqual({ kind: 'none' })
  })
})

describe('placeholder for inline leaves', () => {
  it('does not read a dash followed by a leaf as a list item', () => {
    // A reference pill is read as U+FFFC; "-" + pill + " item" must not look like "- item".
    expect(markdownLineContinuation(['-￼ item'], 0)).toEqual({ kind: 'none' })
  })
})
