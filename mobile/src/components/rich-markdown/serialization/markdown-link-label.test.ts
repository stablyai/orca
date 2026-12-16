// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

describe('phone note link labels', () => {
  it.each([
    '<p><a href="x">a*b*c</a></p>',
    '<p><a href="x">_hidden_ and __bold__</a></p>',
    '<p><a href="x">~~old~~ and ~single~</a></p>',
    '<p><a href="x">see [draft] and a*b</a></p>',
    '<p><a href="x"><strong>bold</strong> a*b*c</a></p>',
    '<p><a href="x"><em>a*b</em> ~x~~</a></p>',
    '<p><a href="x"><code>code*under</code> text_here</a></p>'
  ])('keeps literal punctuation in %s through save and reopen', (html) => {
    const typed = surface('')
    typed.editor.innerHTML = html

    const saved = currentMarkdown(typed.scope)
    expect(surface(saved).html).toBe(html)
    expect(currentMarkdown(surface(saved).scope)).toBe(saved)
  })

  it('leaves bare URL text with a star alone', () => {
    const markdown = 'https://x.test/a*b'

    expect(surface(markdown).html).toBe(
      '<p><a href="https://x.test/a*b" data-bare-url="https://x.test/a*b">https://x.test/a*b</a></p>'
    )
    expect(currentMarkdown(surface(markdown).scope)).toBe(markdown)
  })
})
