import { describe, expect, it } from 'vitest'
import type { BotItemCommentImage } from '../../../../src/shared/bots/bot-items'
import { mobileRenderedInlineImagePaths } from './mobile-inline-image-placement'

const A_PATH = '/host/agent-session-attachments/11111111-2222-3333-4444-555555555551/option-a.png'
const B_PATH = '/host/agent-session-attachments/11111111-2222-3333-4444-555555555552/option b.png'

const images: BotItemCommentImage[] = [
  { path: A_PATH, name: 'option-a.png', bytes: 100 },
  { path: B_PATH, name: 'option b.png', bytes: 200 }
]

describe('mobileRenderedInlineImagePaths', () => {
  it('keeps attachments for images mobile draws only in direct paragraph or table cells', () => {
    const rendered = mobileRenderedInlineImagePaths(
      [
        '![Paragraph](option-a.png)',
        '',
        '| Variant | Shot |',
        '| --- | --- |',
        '| A | ![Cell](option%20b.png) |',
        '',
        '> ![Quote](option-a.png)',
        '',
        '- ![ListItem](option%20b.png)'
      ].join('\n'),
      images
    )
    expect(rendered).toEqual(new Set([A_PATH, B_PATH]))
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
})
