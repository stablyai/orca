import { describe, expect, it } from 'vitest'
import { isCommentBoxExpanded } from './bot-item-comment-box-expansion'

describe('isCommentBoxExpanded', () => {
  it('stays compact for empty text even when placeholder height is tall', () => {
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: '',
        compactTextHeight: 70,
        oneLineHeight: 26
      })
    ).toBe(false)
  })

  it('stays compact for single-line text and expands when wrapped or containing a newline', () => {
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'a',
        compactTextHeight: 26,
        oneLineHeight: 26
      })
    ).toBe(false)
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'wrapped reply',
        compactTextHeight: 48,
        oneLineHeight: 26
      })
    ).toBe(true)
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'line 1\nline 2',
        compactTextHeight: 0,
        oneLineHeight: 26
      })
    ).toBe(true)
  })

  it('scales threshold with oneLineHeight at large text sizes (2x Dynamic Type)', () => {
    // At 2x scale a single line measures ~48pt (above the old 34pt constant) and must stay compact.
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'short at 2x',
        compactTextHeight: 48,
        oneLineHeight: 48
      })
    ).toBe(false)
    // Two lines at 2x scale (~92pt > 48 * 1.5 = 72pt) opens the two-row card.
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'wrapped at 2x scale',
        compactTextHeight: 92,
        oneLineHeight: 48
      })
    ).toBe(true)
  })

  it('respects forceOpen and stays open after forceOpen ends iff entered text wraps at compact width', () => {
    expect(
      isCommentBoxExpanded({
        forceOpen: true,
        text: '',
        compactTextHeight: 0,
        oneLineHeight: 26
      })
    ).toBe(true)
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'short line',
        compactTextHeight: 26,
        oneLineHeight: 26
      })
    ).toBe(false)
    expect(
      isCommentBoxExpanded({
        forceOpen: false,
        text: 'two-line draft typed while mic or photo forced open',
        compactTextHeight: 48,
        oneLineHeight: 26
      })
    ).toBe(true)
  })
})
