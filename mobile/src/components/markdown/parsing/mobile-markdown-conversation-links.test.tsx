import { isValidElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { PhrasingContent } from 'mdast'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios ?? o.default },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('../../../platform/external-links/external-link', () => ({
  openExternalLink: () => {}
}))
vi.mock('../math/MobileMarkdownMath', () => ({
  MobileMarkdownMath: 'MobileMarkdownMath'
}))

import { DEFAULT_MARKDOWN_TONE, stylesSheet } from '../mobile-markdown-styles'
import { renderImageParagraph } from '../blocks/mobile-markdown-image-paragraph'
import { renderInline, type MarkdownInlineContext } from './mobile-markdown-inline'

function hasOnPress(node: ReactNode): boolean {
  if (!node || typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
    return false
  }
  if (Array.isArray(node)) {
    return node.some(hasOnPress)
  }
  if (isValidElement<{ onPress?: unknown; children?: ReactNode }>(node)) {
    return typeof node.props.onPress === 'function' || hasOnPress(node.props.children)
  }
  return false
}

function collectText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(collectText).join('')
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return collectText(node.props.children)
  }
  return ''
}

const ctx: MarkdownInlineContext = {
  onOpenLink: () => {},
  tone: DEFAULT_MARKDOWN_TONE,
  styles: stylesSheet.resolve('dark'),
  textScale: 1,
  chatMath: true
}

function linkNode(url: string, label: string): PhrasingContent {
  return { type: 'link', url, children: [{ type: 'text', value: label }] }
}

describe('mobile conversation:// inline markdown rendering', () => {
  it('renders valid and malformed conversation:// links as plain text without press handlers, while web links stay pressable', () => {
    const valid = renderInline(
      [linkNode('conversation://ce00f905-874b-4e33-85e8-358bdd2f1e03', 'Researcher')],
      ctx
    )
    expect(collectText(valid)).toBe('Researcher')
    expect(hasOnPress(valid)).toBe(false)

    const malformed = renderInline([linkNode('conversation://-leading-dash', 'Broken')], ctx)
    expect(collectText(malformed)).toBe('Broken')
    expect(hasOnPress(malformed)).toBe(false)

    const web = renderInline([linkNode('https://example.com', 'Docs')], ctx)
    expect(collectText(web)).toBe('Docs')
    expect(hasOnPress(web)).toBe(true)
  })

  it('declines document-image links targeting conversation:// so they fall back to inert inline text', () => {
    const renderImage = vi.fn(
      (_url: string, alt: string, _w: number | undefined, _opts: { onPress?: () => void }) => alt
    )
    const blockCtx = {
      ...ctx,
      documentImages: true,
      renderImage
    }
    const paragraphText = { style: undefined, selectable: true }
    const conversationImageLink: PhrasingContent = {
      type: 'link',
      url: 'conversation://ce00f905-874b-4e33-85e8-358bdd2f1e03',
      children: [{ type: 'image', url: 'https://example.com/a.png', alt: 'Worker' }]
    }
    expect(renderImageParagraph([conversationImageLink], [], 0, blockCtx, paragraphText)).toBeNull()
    expect(renderImage).not.toHaveBeenCalled()

    const fallback = renderInline([conversationImageLink], ctx)
    expect(collectText(fallback)).toBe('Worker')
    expect(hasOnPress(fallback)).toBe(false)

    const webImageLink: PhrasingContent = {
      type: 'link',
      url: 'https://example.com',
      children: [{ type: 'image', url: 'https://example.com/a.png', alt: 'Docs' }]
    }
    expect(renderImageParagraph([webImageLink], [], 0, blockCtx, paragraphText)).not.toBeNull()
    expect(renderImage).toHaveBeenCalledTimes(1)
    expect(typeof renderImage.mock.calls[0]?.[3]?.onPress).toBe('function')
  })
})
