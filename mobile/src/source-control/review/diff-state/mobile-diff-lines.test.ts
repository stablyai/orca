import { describe, expect, it } from 'vitest'
import { buildMobileDiffLines } from './mobile-diff-lines'

describe('buildMobileDiffLines', () => {
  it('preserves unchanged sections when a large diff exceeds the edit budget', () => {
    const original = Array.from({ length: 600 }, (_, index) => `line-${index + 1}`)
    const modified = [
      ...Array.from({ length: 134 }, (_, index) => `header-${index}`),
      ...original.slice(0, 300),
      ...Array.from({ length: 133 }, (_, index) => `middle-${index}`),
      ...original.slice(300, 486)
    ]

    const { lines, truncated } = buildMobileDiffLines(
      `${original.join('\n')}\n`,
      `${modified.join('\n')}\n`
    )

    expect(truncated).toBe(false)
    expect(lines.filter((line) => line.kind === 'add')).toHaveLength(267)
    expect(lines.filter((line) => line.kind === 'delete')).toHaveLength(114)
    expect(lines[134]).toEqual({
      kind: 'context',
      text: 'line-1',
      oldLineNumber: 1,
      newLineNumber: 135
    })
    expect(lines[567]).toEqual({
      kind: 'context',
      text: 'line-301',
      oldLineNumber: 301,
      newLineNumber: 568
    })
    expect(lines[753]).toEqual({ kind: 'delete', text: 'line-487', oldLineNumber: 487 })
  })

  it('splits files that use lone CR line endings into separate diff lines', () => {
    const { lines } = buildMobileDiffLines('a\rb\rc', 'a\rb\rX')
    expect(lines).toEqual([
      { kind: 'context', text: 'a', oldLineNumber: 1, newLineNumber: 1 },
      { kind: 'context', text: 'b', oldLineNumber: 2, newLineNumber: 2 },
      { kind: 'delete', text: 'c', oldLineNumber: 3 },
      { kind: 'no-final-newline', text: '' },
      { kind: 'add', text: 'X', newLineNumber: 3 },
      { kind: 'no-final-newline', text: '' }
    ])
  })

  it('shows a change when a CR-only file is converted to LF', () => {
    expect(buildMobileDiffLines('a\rb\r', 'a\nb\n').lines).toEqual([
      { kind: 'delete', text: 'a\rb\r', oldLineNumber: 1 },
      { kind: 'no-final-newline', text: '' },
      { kind: 'add', text: 'a', newLineNumber: 1 },
      { kind: 'add', text: 'b', newLineNumber: 2 }
    ])
  })

  it('reports final newline changes without giving the marker a file line number', () => {
    const withoutNewline = 'host=localhost\nport=8080'
    const withNewline = `${withoutNewline}\n`
    const removed = { kind: 'delete', text: 'port=8080', oldLineNumber: 2 }
    const added = { kind: 'add', text: 'port=8080', newLineNumber: 2 }
    const marker = { kind: 'no-final-newline', text: '' }

    expect(buildMobileDiffLines(withNewline, withoutNewline).lines.slice(1)).toEqual([
      removed,
      added,
      marker
    ])
    expect(
      buildMobileDiffLines(withoutNewline, withNewline, { ignoreTrimWhitespace: true }).lines.slice(
        1
      )
    ).toEqual([removed, marker, added])
    expect(buildMobileDiffLines('a\nb', 'a\nb\nc', { ignoreTrimWhitespace: true }).lines).toEqual([
      { kind: 'context', text: 'a', oldLineNumber: 1, newLineNumber: 1 },
      { kind: 'delete', text: 'b', oldLineNumber: 2 },
      marker,
      { kind: 'add', text: 'b', newLineNumber: 2 },
      { kind: 'add', text: 'c', newLineNumber: 3 },
      marker
    ])
    expect(buildMobileDiffLines('a\nb\nc\n', 'a\nb').lines.slice(1)).toEqual([
      { kind: 'delete', text: 'b', oldLineNumber: 2 },
      { kind: 'delete', text: 'c', oldLineNumber: 3 },
      { kind: 'add', text: 'b', newLineNumber: 2 },
      marker
    ])
  })
})
