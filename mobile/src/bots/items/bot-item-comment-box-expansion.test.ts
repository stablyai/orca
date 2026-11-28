import { describe, expect, it } from 'vitest'
import {
  COMMENT_BOX_ONE_LINE_MAX_HEIGHT,
  isCommentBoxExpanded
} from './bot-item-comment-box-expansion'

describe('isCommentBoxExpanded', () => {
  it('stays compact for empty text even when placeholder height is tall', () => {
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: '',
        compactTextHeight: COMMENT_BOX_ONE_LINE_MAX_HEIGHT + 20
      })
    ).toBe(false)
  })

  it('stays compact for single-line text and expands when wrapped or containing a newline', () => {
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'a',
        compactTextHeight: COMMENT_BOX_ONE_LINE_MAX_HEIGHT
      })
    ).toBe(false)
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'wrapped reply',
        compactTextHeight: COMMENT_BOX_ONE_LINE_MAX_HEIGHT + 1
      })
    ).toBe(true)
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'line 1\nline 2',
        compactTextHeight: 0
      })
    ).toBe(true)
  })

  it('respects forceOpen and stays open after forceOpen ends iff entered text wraps at compact width', () => {
    expect(
      isCommentBoxExpanded({
        forceOpen: true,
        text: '',
        compactTextHeight: 0
      })
    ).toBe(true)
    // Dictation cancelled / last photo removed with one-line text -> collapses back to one row.
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'short line',
        compactTextHeight: 30
      })
    ).toBe(false)
    // Dictation cancelled / last photo removed with two-line text -> stays open without needing a layout event.
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'two-line draft typed while mic or photo forced open',
        compactTextHeight: 48
      })
    ).toBe(true)
  })
})
