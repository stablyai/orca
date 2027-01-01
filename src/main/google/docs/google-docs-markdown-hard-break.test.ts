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

it('keeps quoted list items and paragraphs apart, but still joins wrapped quotes and code', async () => {
  expect(
    await markdownToDocText(
      '> Before we\n> leave:\n> - Buy milk\n> - Call Ann\n>\n> Founded in\n> 2024. Then\n>\n> ```\n> ~~~\n> # a\n> - b\n> ```\n>\n> Done\n\n**After**'
    )
  ).toMatchObject({
    text: 'Before we leave:\n- Buy milk\n- Call Ann\nFounded in 2024. Then\n~~~ # a - b\nDone\nAfter',
    spans: [
      { start: 61, end: 72, code: true },
      { start: 78, end: 83, bold: true }
    ]
  })
  // A fence can open on the item's own line.
  expect(
    await markdownToDocText('> - ```sh\n>   # install\n>   npm i\n>   ```\n> - next\n\n**After**')
  ).toMatchObject({
    text: '- sh   # install   npm i   \n- next\nAfter',
    spans: [
      { start: 2, end: 27, code: true },
      { start: 35, end: 40, bold: true }
    ]
  })
})
