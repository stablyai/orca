import { expect, it } from 'vitest'
import { appendRequests, markdownToDocText } from './google-docs-markdown'

it('keeps explicit line breaks inside a Docs paragraph and styles the inserted text', async () => {
  const markdown = [
    '😀 **Team**  ',
    '_Street_\\',
    '[City](https://example.test)',
    'soft wrap'
  ].join('\n')
  const requests = await appendRequests(markdown, 5, true)

  expect(requests).toEqual(
    expect.arrayContaining([
      {
        insertText: {
          location: { index: 5 },
          text: '\n😀 Team\vStreet\vCity soft wrap'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 9, endIndex: 13 },
          textStyle: { bold: true },
          fields: 'bold'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 14, endIndex: 20 },
          textStyle: { italic: true },
          fields: 'italic'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 21, endIndex: 25 },
          textStyle: { link: { url: 'https://example.test' } },
          fields: 'link'
        }
      }
    ])
  )

  expect(
    (
      await markdownToDocText(
        [
          'literal\\\\',
          'next',
          '',
          'ending\\',
          '',
          '# Title',
          '```text',
          'raw  ',
          'path\\',
          '```'
        ].join('\n')
      )
    ).text
  ).toBe('literal\\ next\nending\\\nTitle\nraw  \npath\\')
})
