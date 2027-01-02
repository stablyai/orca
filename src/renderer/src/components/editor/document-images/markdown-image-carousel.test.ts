// @vitest-environment happy-dom

import { MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import CommentMarkdown from '../../comment-markdown/CommentMarkdown'
import {
  expandMarkdownImageCarouselsForExport,
  markdownImageCarouselExports,
  resolveDocumentCarouselSrc
} from './markdown-image-carousel-export'
import { RichMarkdownCodeBlockLowlight } from '../rich-markdown/code-blocks/rich-markdown-lowlight'

describe('Markdown image carousel integration', () => {
  it('preserves 4+ backtick carousel fences and slide separators across rich serialization', () => {
    const manager = new MarkdownManager({
      extensions: [StarterKit.configure({ codeBlock: false }), RichMarkdownCodeBlockLowlight]
    })
    const samples = [
      '````carousel\n![Forest](forest.png)\n<!-- slide -->\n![Sunset](sunset.png)\n````',
      '`````carousel\n````ts\nconst x = 1\n````\n<!-- slide -->\n![Forest](forest.png)\n`````',
      '~~~~carousel `note`\n![Forest](forest.png)\n~~~~'
    ]
    for (const markdown of samples) {
      expect(manager.serialize(manager.parse(markdown))).toBe(markdown)
    }
  })

  it('enforces CommentMarkdown carousel URL and renderMermaid boundaries', () => {
    const remoteCarousel =
      '````carousel\n![One](https://example.com/one.png)\n<!-- slide -->\n![Two](https://example.com/two.png)\n````'
    const remoteHtml = renderToStaticMarkup(
      createElement(CommentMarkdown, { content: remoteCarousel, variant: 'document' })
    )
    expect(remoteHtml).toContain('aria-roledescription="carousel"')
    expect(remoteHtml).toContain('https://example.com/one.png')

    const disabledHtml = renderToStaticMarkup(
      createElement(CommentMarkdown, {
        content: remoteCarousel,
        variant: 'document',
        renderMermaid: false
      })
    )
    expect(disabledHtml).not.toContain('aria-roledescription="carousel"')

    for (const blockedSrc of [
      'file:///etc/passwd',
      '/Users/victim/secret.png',
      '//attacker/share/secret.png',
      './local.png'
    ]) {
      const blockedHtml = renderToStaticMarkup(
        createElement(CommentMarkdown, {
          content: `\`\`\`\`carousel\n![Secret](${blockedSrc})\n\`\`\`\``,
          variant: 'document'
        })
      )
      expect(blockedHtml).not.toContain('aria-roledescription="carousel"')
      expect(blockedHtml).not.toContain('<img')
    }
  })

  it('blocks local carousel paths in non-file editors while permitting https and mapped imageUrls', () => {
    expect(resolveDocumentCarouselSrc('/Users/victim/secret.png', { filePath: '' })).toBeNull()
    expect(
      resolveDocumentCarouselSrc('file:///Users/victim/secret.png', { filePath: '' })
    ).toBeNull()
    expect(resolveDocumentCarouselSrc('./forest.png', { filePath: '' })).toBeNull()
    expect(resolveDocumentCarouselSrc('https://example.com/a.png', { filePath: '' })).toBe(
      'https://example.com/a.png'
    )
    expect(
      resolveDocumentCarouselSrc('attachment://1', {
        filePath: '',
        imageUrls: { 'attachment://1': 'https://cdn.example.com/1.png' }
      })
    ).toBe('https://cdn.example.com/1.png')
    expect(resolveDocumentCarouselSrc('./forest.png', { filePath: '/workspace/doc.md' })).toBe(
      './forest.png'
    )
  })

  it('exports the original slides when a later carousel changes during export', async () => {
    const subtree = document.createElement('div')
    const first = document.createElement('div')
    const second = document.createElement('div')
    const imageContext = { filePath: '' }
    const original = 'https://example.com/second.png'
    for (const [carousel, src] of [
      [first, 'https://example.com/first.png'],
      [second, original]
    ] as const) {
      carousel.dataset.orcaImageCarousel = 'true'
      subtree.append(carousel)
      markdownImageCarouselExports.set(carousel, { images: [{ src, alt: '' }], imageContext })
    }

    const clone = document.importNode(subtree, true)
    const expansion = expandMarkdownImageCarouselsForExport(subtree, clone, async (src) => src)
    markdownImageCarouselExports.set(second, {
      images: [{ src: 'https://example.com/edited.png', alt: '' }],
      imageContext
    })
    await expansion

    expect(clone.querySelectorAll('img')[1]?.src).toBe(original)
  })
})
