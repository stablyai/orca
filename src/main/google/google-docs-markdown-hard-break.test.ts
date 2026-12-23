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

it('preserves literal backslashes where CommonMark does not continue the paragraph', async () => {
  for (const [markdown, text] of [
    ['    docker run \\\n    --rm image', 'docker run \\ --rm image'],
    ['keep\\\n>\nnext', 'keep\\  next'],
    ['keep\\\n#\nnext', 'keep\\ # next'],
    ['keep\\\n-\nnext', 'keep\\ - next'],
    ['heading\\\n===\nnext', 'heading\\ === next'],
    ['>     docker run \\\n>     --rm image', '    docker run \\     --rm image'],
    ['~~~sh\npath\\\nnext\n~~~', 'path\\\nnext']
  ] as const) {
    expect((await appendRequests(markdown, 1, false))[0]).toEqual({
      insertText: { location: { index: 1 }, text }
    })
  }

  expect((await markdownToDocText('- item\n\n    one\\\n    two')).text).toBe('item\none\vtwo')
  expect((await markdownToDocText('```\na\n\nb\\\n```\none  \ntwo')).text).toBe(
    'a\n\nb\\\none\vtwo'
  )
  expect((await markdownToDocText('> keep\\\n> next')).text).toBe('keep\vnext')
  expect((await markdownToDocText('first  \r\nsecond\\\r\nthird')).text).toBe(
    'first\vsecond\vthird'
  )
})

it('keeps every break in a paragraph too long to parse at once', async () => {
  const markdown = `${'Spoken words  \nmore words\\\n'.repeat(200)}end`
  expect((await markdownToDocText(markdown)).text).toBe(
    `${'Spoken words\vmore words\v'.repeat(200)}end`
  )
})
