import { describe, expect, it } from 'vitest'
import {
  getMarkdownPreviewLinkTarget,
  resolveImageAbsolutePath,
  resolveMarkdownPreviewHref
} from './markdown-preview-links'

describe('resolves preview links and images in folders with a # in the name', () => {
  it('keeps a # folder before the #L line fragment', () => {
    expect(resolveMarkdownPreviewHref('docs/C#/guide.md#L4', '/repo/README.md')?.toString()).toBe(
      'file:///repo/docs/C%23/guide.md#L4'
    )
    expect(getMarkdownPreviewLinkTarget('docs/C#/guide.md#L4', '/repo/README.md')).toBe(
      'file:///repo/docs/C%23/guide.md#L4'
    )
  })

  it('resolves an absolute path under a # folder', () => {
    expect(
      resolveMarkdownPreviewHref('/repo/docs/C#/guide.md', '/repo/README.md')?.toString()
    ).toBe('file:///repo/docs/C%23/guide.md')
  })

  it('finds local images under a # folder', () => {
    expect(resolveImageAbsolutePath('images/C#/pic.png', '/repo/README.md')).toBe(
      '/repo/images/C#/pic.png'
    )
  })

  it('leaves web addresses and their fragments alone', () => {
    expect(
      resolveMarkdownPreviewHref('https://example.com/docs/C#/a', '/repo/README.md')?.toString()
    ).toBe('https://example.com/docs/C#/a')
  })
})
