// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  applyMarkdownPreviewSearchHighlights,
  type MarkdownPreviewSearchInstance
} from './markdown-preview-search'

describe('applyMarkdownPreviewSearchHighlights document-only scope', () => {
  it('excludes hidden KaTeX MathML text from document-only search matches', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<p><span class="katex"><span class="katex-mathml"><math><mi>x</mi></math></span><span class="katex-html"><span>x</span></span></span>x</p>'
    document.body.append(root)
    const instance: MarkdownPreviewSearchInstance = {}
    const ranges = applyMarkdownPreviewSearchHighlights(instance, root, 'x', {
      documentOnly: true
    })
    expect(ranges).toHaveLength(2)
    expect(
      ranges.every((range) => !range.startContainer.parentElement?.closest('.katex-mathml'))
    ).toBe(true)
  })
})
