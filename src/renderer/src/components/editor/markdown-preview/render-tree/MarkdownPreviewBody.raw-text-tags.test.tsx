// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MarkdownPreviewBody } from './MarkdownPreviewBody'

afterEach(cleanup)

describe('MarkdownPreviewBody raw-text HTML tags in prose', () => {
  // GitHub (POST /markdown, mode gfm) shows the line whole: GFM's tagfilter escapes the tag.
  it('shows a <title> tag in prose as GitHub does', () => {
    const line = 'Set the <title> in app/layout.tsx so the tab shows the product name.'
    const { container } = render(<MarkdownPreviewBody content={line} components={{}} />)

    expect(container.textContent?.trim()).toBe(line)
    expect(container.querySelector('title')).toBeNull()
  })
})
