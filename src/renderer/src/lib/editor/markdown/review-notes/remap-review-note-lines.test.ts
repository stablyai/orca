import { describe, expect, it } from 'vitest'
import { remapReviewNoteLineRange } from './remap-review-note-lines'

const BASE_DOC = [
  '## Basket',
  '- Write the code',
  '- Test it',
  '',
  '## Payment',
  '- Write the code',
  '- Test it',
  '',
  '## Receipt',
  '- Write the code',
  '- Test it'
].join('\n')

describe('remapReviewNoteLineRange', () => {
  it('shifts a duplicate passage under Payment down when a section is inserted at the top', () => {
    const updatedDoc = ['## Intro', '- Overview', '- Scope', '', BASE_DOC].join('\n')

    expect(
      remapReviewNoteLineRange(BASE_DOC, updatedDoc, {
        startLine: 7,
        lineNumber: 7
      })
    ).toEqual({ lineNumber: 11 })
  })

  it('shifts a multi-line range when lines are inserted above it', () => {
    const updatedDoc = ['## Intro', '', BASE_DOC].join('\n')

    expect(
      remapReviewNoteLineRange(BASE_DOC, updatedDoc, {
        startLine: 6,
        lineNumber: 7
      })
    ).toEqual({ startLine: 8, lineNumber: 9 })
  })

  it('shifts upward when lines are deleted above the passage', () => {
    const updatedDoc = BASE_DOC.split('\n').slice(4).join('\n')

    expect(
      remapReviewNoteLineRange(BASE_DOC, updatedDoc, {
        startLine: 7,
        lineNumber: 7
      })
    ).toEqual({ lineNumber: 3 })
  })

  it('keeps the line range unchanged when an edit happens strictly below it', () => {
    const updatedDoc = `${BASE_DOC}\n\n## Footer\n- Done`

    expect(
      remapReviewNoteLineRange(BASE_DOC, updatedDoc, {
        startLine: 6,
        lineNumber: 7
      })
    ).toEqual({ startLine: 6, lineNumber: 7 })
  })

  it('normalizes CRLF line endings before computing the shift', () => {
    const updatedDoc = ['## Intro', '', BASE_DOC].join('\r\n')

    expect(
      remapReviewNoteLineRange(BASE_DOC.replaceAll('\n', '\r\n'), updatedDoc, {
        lineNumber: 7
      })
    ).toEqual({ lineNumber: 9 })
  })

  it('returns the same range when content is unchanged', () => {
    const range = { startLine: 6, lineNumber: 7 }
    expect(remapReviewNoteLineRange(BASE_DOC, BASE_DOC, range)).toBe(range)
  })
})
