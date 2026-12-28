import { describe, expect, it } from 'vitest'
import type { BotItemCommentImage } from '../../../../src/shared/bots/items/bot-items'
import {
  mobileInlineImageGalleryImages,
  mobileRenderedInlineImagePaths
} from './mobile-inline-image-placement'

const A_PATH = '/host/agent-session-attachments/11111111-2222-3333-4444-555555555551/option-a.png'
const B_PATH = '/host/agent-session-attachments/11111111-2222-3333-4444-555555555552/option b.png'
const QUOTE_PATH = '/host/agent-session-attachments/11111111-2222-3333-4444-555555555553/quote.png'
const LIST_PATH = '/host/agent-session-attachments/11111111-2222-3333-4444-555555555554/list.png'
const HASH_PATH = '/host/agent-session-attachments/11111111-2222-3333-4444-555555555555/a#b.png'
const BAD_PERCENT_PATH =
  '/host/agent-session-attachments/11111111-2222-3333-4444-555555555556/a b%ZZ.png'

const OPEN_INSIGHT = '`★ Insight ─────────────────────────────────────`'
const CLOSE_INSIGHT = '`─────────────────────────────────────────────────`'

const images: BotItemCommentImage[] = [
  { path: A_PATH, name: 'option-a.png', bytes: 100 },
  { path: B_PATH, name: 'option b.png', bytes: 200 },
  { path: QUOTE_PATH, name: 'quote.png', bytes: 300 },
  { path: LIST_PATH, name: 'list.png', bytes: 400 }
]

describe('mobileRenderedInlineImagePaths', () => {
  it('keeps attachments for images mobile draws only in direct paragraph or table cells', () => {
    const markdown = [
      '![Paragraph](option-a.png)',
      '',
      '| Variant | Shot |',
      '| --- | --- |',
      '| A | ![Cell](option%20b.png) |'
    ].join('\n')
    const rendered = mobileRenderedInlineImagePaths(markdown, images)
    expect(rendered).toEqual(new Set([A_PATH, B_PATH]))
  })

  it('finds images nested in blockquotes with a path unique to the quote', () => {
    const rendered = mobileRenderedInlineImagePaths('> ![Quote](quote.png)', images)
    expect(rendered).toEqual(new Set([QUOTE_PATH]))
  })

  it('finds images nested in list items with a path unique to the list', () => {
    const rendered = mobileRenderedInlineImagePaths('- ![List](list.png)', images)
    expect(rendered).toEqual(new Set([LIST_PATH]))
  })

  it('does not count an indented image as a paragraph after an Insight quote turns it into code', () => {
    const markdown = [OPEN_INSIGHT, '    ![x](option-a.png)', CLOSE_INSIGHT].join('\n')
    expect(mobileRenderedInlineImagePaths(markdown, images)).toEqual(new Set())
  })

  it('draws a leading-indented sole image inline once the renderer trims the document start', () => {
    expect(mobileRenderedInlineImagePaths('    ![x](option-a.png)', images)).toEqual(
      new Set([A_PATH])
    )
  })

  it('excludes images nested in bold, headings, links, or code, so their strip entries stay', () => {
    const markdown = [
      '**![Bold](option-a.png)**',
      '',
      '# ![Heading](option%20b.png)',
      '',
      '[![Linked](option-a.png)](https://example.com)',
      '',
      '```',
      '![Code](option b.png)',
      '```'
    ].join('\n')
    const rendered = mobileRenderedInlineImagePaths(markdown, images)
    expect(rendered).toEqual(new Set())
  })

  it('matches encoded and literal-space destinations to the same attachment path', () => {
    const encoded = mobileRenderedInlineImagePaths('![x](option%20b.png)', images)
    const literal = mobileRenderedInlineImagePaths('![x](<option b.png>)', images)
    expect(encoded).toEqual(new Set([B_PATH]))
    expect(literal).toEqual(new Set([B_PATH]))
  })

  it('includes slides from closed carousel fences and ignores unclosed or invalid carousel fences', () => {
    const closed = [
      '```carousel',
      '![B](option%20b.png)',
      '<!-- slide -->',
      '![A](option-a.png)',
      '```'
    ].join('\n')
    expect([...mobileRenderedInlineImagePaths(closed, images)]).toEqual([B_PATH, A_PATH])

    const quoted = ['> ```carousel', '> ![Quote](quote.png)', '> ```'].join('\n')
    expect(mobileRenderedInlineImagePaths(quoted, images)).toEqual(new Set([QUOTE_PATH]))

    const unclosed = ['```carousel', '![A](option-a.png)'].join('\n')
    expect(mobileRenderedInlineImagePaths(unclosed, images)).toEqual(new Set())

    const invalid = ['```carousel', 'plain text', '![A](option-a.png)', '```'].join('\n')
    expect(mobileRenderedInlineImagePaths(invalid, images)).toEqual(new Set())
  })

  it('deduplicates carousel attachments beyond the 6-image fold threshold in gallery order', () => {
    const sevenImages: BotItemCommentImage[] = Array.from({ length: 7 }, (_, index) => ({
      path: `/host/agent-session-attachments/22222222-3333-4444-5555-66666666660${index}/shot-${index}.png`,
      name: `shot-${index}.png`,
      bytes: 100 + index
    }))
    const carousel = ['```carousel', '![Seventh](shot-6.png)', '```'].join('\n')
    const rendered = mobileRenderedInlineImagePaths(carousel, sevenImages)
    expect(rendered).toEqual(new Set([sevenImages[6]!.path]))
    const ordered = mobileInlineImageGalleryImages(sevenImages, rendered)
    expect(ordered[0]).toBe(sevenImages[6])
    expect(sevenImages.filter((image) => !rendered.has(image.path))).toHaveLength(6)
  })

  it('handles lone surrogates, surplus table cells, footnotes, escaped backslashes, and malformed percent escapes', () => {
    const extraImages: BotItemCommentImage[] = [
      ...images,
      { path: HASH_PATH, name: 'a#b.png', bytes: 500 },
      { path: BAD_PERCENT_PATH, name: 'a b%ZZ.png', bytes: 600 }
    ]
    expect(() => mobileRenderedInlineImagePaths('![x](a\uD800.png)', extraImages)).not.toThrow()
    expect(mobileRenderedInlineImagePaths('![x](a\uD800.png)', extraImages)).toEqual(new Set())

    const surplusCell = ['| H |', '|---|', '| value | ![x](option-a.png) |'].join('\n')
    expect(mobileRenderedInlineImagePaths(surplusCell, extraImages)).toEqual(new Set())

    const referencedFootnote = ['See [^x]', '', '[^x]: ![x](option-a.png)'].join('\n')
    expect(mobileRenderedInlineImagePaths(referencedFootnote, extraImages)).toEqual(
      new Set([A_PATH])
    )
    expect(mobileRenderedInlineImagePaths('[^x]: ![x](option-a.png)', extraImages)).toEqual(
      new Set()
    )

    expect(mobileRenderedInlineImagePaths('![x](a\\\\#b.png)', extraImages)).toEqual(new Set())
    expect(mobileRenderedInlineImagePaths('![x](a\\#b.png)', extraImages)).toEqual(
      new Set([HASH_PATH])
    )
    expect(mobileRenderedInlineImagePaths('![x](<a b%ZZ.png>)', extraImages)).toEqual(
      new Set([BAD_PERCENT_PATH])
    )
  })
})

describe('mobileInlineImageGalleryImages', () => {
  it('orders inline-rendered images first in render order, then the remaining bottom attachments', () => {
    // option-a.png is inside bold, so it stays in the bottom strip; option b.png renders inline.
    const ordered = mobileInlineImageGalleryImages(images, new Set([B_PATH]))
    expect(ordered.map((image) => image.path)).toEqual([B_PATH, A_PATH, QUOTE_PATH, LIST_PATH])
  })
})
