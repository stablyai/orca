// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RichMarkdownAnnotationOverlay } from './RichMarkdownAnnotationOverlay'
import type { RichMarkdownAnnotationTarget } from './rich-markdown-review-annotations'

afterEach(cleanup)

function createPopover(selectedText: string): RichMarkdownAnnotationTarget {
  return {
    lineNumber: 4,
    from: 10,
    to: 10 + selectedText.length,
    selectedText,
    top: 120,
    buttonTop: 96
  }
}

describe('RichMarkdownAnnotationOverlay quote preview', () => {
  it('renders the normalized selected passage under the Selected text heading', () => {
    const { container } = render(
      <RichMarkdownAnnotationOverlay
        target={null}
        popover={createPopover('  First line\n  second   line  ')}
        markdownSourceLineOffset={0}
        onOpenPopover={vi.fn()}
        onCancelPopover={vi.fn()}
        onSubmit={vi.fn(async () => {})}
      />
    )

    expect(screen.getByText('Selected text')).not.toBeNull()
    expect(container.querySelector('.orca-diff-comment-quote-text')?.textContent).toBe(
      'First line second line'
    )
  })
})
