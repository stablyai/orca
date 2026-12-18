// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MarkdownPreviewBody } from './MarkdownPreviewBody'

afterEach(cleanup)

// CommonMark lets an unquoted attribute value contain `/` (only whitespace, " ' = < > and ` end
// it), so GitHub draws these README lines as a link and an image.
function renderPreview(content: string): HTMLElement {
  return render(<MarkdownPreviewBody content={content} components={{}} />).container
}

function text(container: HTMLElement): string {
  return (container.textContent ?? '').trim()
}

function links(container: HTMLElement): [string | null, string | null][] {
  return [...container.querySelectorAll('a')].map((link) => [
    link.textContent,
    link.getAttribute('href')
  ])
}

describe('MarkdownPreviewBody raw HTML with an unquoted attribute value', () => {
  it('draws a citation link whose href is an unquoted URL', () => {
    const container = renderPreview(
      'Generally, increasing performance means serving more units of work.<sup><a href=http://www.allthingsdistributed.com/2006/03/a_word_on_scalability.html>1</a></sup>'
    )

    expect(text(container)).toBe(
      'Generally, increasing performance means serving more units of work.1'
    )
    expect(links(container)).toEqual([
      ['1', 'http://www.allthingsdistributed.com/2006/03/a_word_on_scalability.html']
    ])
  })

  it('draws an image whose src is an unquoted relative path', () => {
    const container = renderPreview('<img src=docs/screenshot.png width=600>')

    expect(text(container)).toBe('')
    expect(container.querySelector('img')?.getAttribute('src')).toBe('docs/screenshot.png')
  })
})
