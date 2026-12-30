import { describe, expect, it } from 'vitest'
import {
  COMMENT_BODY_LAYOUT_MAX_LINES,
  getCommentBodyLayoutLineCount
} from './comment-body-line-count'

const LONG_FIRST_LINE = 'x'.repeat(64 * 1024)

describe('getCommentBodyLayoutLineCount', () => {
  it('counts an empty body as one line', () => {
    expect(getCommentBodyLayoutLineCount('')).toBe(1)
  })

  it('counts a single line without a newline as one line', () => {
    expect(getCommentBodyLayoutLineCount('one line')).toBe(1)
  })

  it('counts every newline of a normal body', () => {
    expect(getCommentBodyLayoutLineCount('a\nb\nc')).toBe(3)
  })

  it('counts a trailing newline as its own line', () => {
    expect(getCommentBodyLayoutLineCount('a\n')).toBe(2)
  })

  it('caps the count at the layout maximum', () => {
    expect(getCommentBodyLayoutLineCount(`${'a\n'.repeat(200)}end`)).toBe(
      COMMENT_BODY_LAYOUT_MAX_LINES
    )
  })

  it('returns the cap once the 80th line starts, without scanning the rest of the body', () => {
    expect(getCommentBodyLayoutLineCount(`${'\n'.repeat(79)}${'x'.repeat(2_000_000)}`)).toBe(
      COMMENT_BODY_LAYOUT_MAX_LINES
    )
  })

  it('counts lines that follow a first line longer than the old 64K scan window', () => {
    expect(getCommentBodyLayoutLineCount(`${LONG_FIRST_LINE}\nline2\nline3`)).toBe(3)
  })

  it('counts lines past the old scan window even when an earlier newline was inside it', () => {
    const body = `${'a'.repeat(30_000)}\n${'b'.repeat(40_000)}\nthird\nfourth`
    expect(getCommentBodyLayoutLineCount(body)).toBe(4)
  })

  it('still caps at the layout maximum when many lines follow a long first line', () => {
    expect(getCommentBodyLayoutLineCount(`${LONG_FIRST_LINE}\n${'line\n'.repeat(200)}`)).toBe(
      COMMENT_BODY_LAYOUT_MAX_LINES
    )
  })
})
