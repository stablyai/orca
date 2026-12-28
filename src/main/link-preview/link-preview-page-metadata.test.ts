import { describe, expect, it } from 'vitest'
import { readLinkPreviewMetadata } from './link-preview-page-metadata'

describe('readLinkPreviewMetadata', () => {
  it('ignores empty or whitespace meta content so a later populated tag with the same name is kept', () => {
    const html = [
      '<!doctype html><html><head>',
      '<meta property="og:title" content="" />',
      '<meta property="og:title" content="Real Article Title" />',
      '<meta property="og:title" content="Second Title" />',
      '<meta name="description" content="   " />',
      '<meta name="description" content="Actual page summary" />',
      '<meta property="og:image" content="" />',
      '<meta property="og:image" content="/images/card.png" />',
      '</head><body></body></html>'
    ].join('\n')

    const metadata = readLinkPreviewMetadata(
      Buffer.from(html, 'utf8'),
      new URL('https://example.com/posts/1'),
      'text/html; charset=utf-8'
    )

    expect(metadata).toMatchObject({
      title: 'Real Article Title',
      description: 'Actual page summary',
      imageUrl: 'https://example.com/images/card.png'
    })
  })
})
