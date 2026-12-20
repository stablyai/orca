// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ScrollingText, isScrollingTextOverflowing } from './scrolling-text'

afterEach(cleanup)

describe('isScrollingTextOverflowing', () => {
  it('treats a sub-pixel remainder as fitting', () => {
    expect(isScrollingTextOverflowing({ clientWidth: 200 }, { scrollWidth: 201 })).toBe(false)
    expect(isScrollingTextOverflowing({ clientWidth: 200 }, { scrollWidth: 202 })).toBe(true)
    expect(isScrollingTextOverflowing({ clientWidth: 200 }, { scrollWidth: 150 })).toBe(false)
  })
})

describe('ScrollingText', () => {
  it('renders the label and its full text as the native title', () => {
    render(
      <ScrollingText title="WorkBuddy2API / DeepSeek-V4.1-Flash">
        WorkBuddy2API / DeepSeek-V4.1-Flash
      </ScrollingText>
    )
    const box = document.querySelector<HTMLElement>('[data-scrolling-text]')
    expect(box).not.toBeNull()
    expect(box?.getAttribute('title')).toBe('WorkBuddy2API / DeepSeek-V4.1-Flash')
    expect(screen.getByText('WorkBuddy2API / DeepSeek-V4.1-Flash')).toBeTruthy()
    // jsdom lays out nothing, so no label is marked scrolling until it is measured as overflowing.
    expect(box?.getAttribute('data-scrolling')).toBeNull()
  })

  it('marks a standalone pill so it scrolls without a row highlight', () => {
    render(<ScrollingText always>Long label</ScrollingText>)
    expect(
      document.querySelector('[data-scrolling-text]')?.getAttribute('data-scrolling-text')
    ).toBe('always')
  })
})
