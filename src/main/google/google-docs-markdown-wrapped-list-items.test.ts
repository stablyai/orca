import { expect, it } from 'vitest'
import { appendRequests, markdownToDocText } from './google-docs-markdown'

async function listRequests(markdown: string): Promise<unknown[]> {
  const requests = await appendRequests(markdown, 1, false)
  return requests.filter(
    (request) =>
      typeof request === 'object' && request !== null && 'createParagraphBullets' in request
  )
}

it('keeps a list item that wraps onto more lines whole, so its list stays one list', async () => {
  const markdown = [
    '1. Export the **old**',
    '   data and `check`',
    'the _totals_',
    '2. Import it',
    '3. Tell the team'
  ].join('\n')
  const { text } = await markdownToDocText(markdown)

  expect(text).toBe('Export the old data and check the totals\nImport it\nTell the team')
  expect(await listRequests(markdown)).toEqual([
    {
      createParagraphBullets: {
        range: { startIndex: 1, endIndex: 1 + text.length },
        bulletPreset: 'NUMBERED_DECIMAL_ALPHA_ROMAN'
      }
    }
  ])
})

it('joins wrapped lines to the nested item they follow and keeps their styles and line breaks', async () => {
  const { text, spans } = await markdownToDocText(
    ['- Plan', '  - Book the room\\', '    for **Friday**', '- Send invites'].join('\n')
  )

  expect(text).toBe('Plan\n\tBook the room\vfor Friday\nSend invites')
  const start = text.indexOf('Friday')
  expect(spans).toEqual([{ start, end: start + 'Friday'.length, bold: true }])
})

it('keeps a style, link or code span that wraps onto the next line', async () => {
  const { text, spans } = await markdownToDocText(
    'Ship **on\nFriday** per [the release\nplan](https://a.b) with `npm\npublish`.'
  )

  expect(text).toBe('Ship on Friday per the release plan with npm publish.')
  expect(spans).toEqual([
    { start: 5, end: 14, bold: true },
    { start: 19, end: 35, link: 'https://a.b' },
    { start: 41, end: 52, code: true }
  ])
})

it('ends a wrapped list item where the next block starts', async () => {
  const { text, paragraphs } = await markdownToDocText(
    [
      '- one',
      '  wraps',
      '> quote',
      '',
      '- two',
      '',
      'after',
      '',
      '- three',
      '| a | b |',
      '',
      '- ',
      'four',
      '',
      '- five',
      '-',
      '- six',
      'a | b',
      '--- | ---'
    ].join('\n')
  )

  expect(text.split('\n')).toEqual([
    'one wraps',
    'quote',
    'two',
    'after',
    'three',
    '| a | b |',
    '',
    'four',
    'five',
    '-',
    'six',
    'a | b'
  ])
  expect(paragraphs.map(({ list }) => list ?? null)).toEqual([
    'bullet',
    null,
    'bullet',
    null,
    'bullet',
    null,
    'bullet',
    null,
    'bullet',
    null,
    'bullet',
    null
  ])
})

it('turns a paragraph underlined with = or - into a heading', async () => {
  const { text, paragraphs } = await markdownToDocText(
    ['Release *notes*', '=====', 'What', 'changed', '---', 'Body'].join('\n')
  )

  expect(text).toBe('Release notes\nWhat changed\nBody')
  expect(paragraphs.map((paragraph) => paragraph.heading)).toEqual([1, 2, undefined])
})

it.each([
  { markdown: 'Intro\n\n---\n- item\n---\n> quote\n---\nEnd', text: 'Intro\nitem\nquote\nEnd' },
  { markdown: '- item\n\n  more\n---\nEnd', text: 'item\nmore\nEnd' },
  { markdown: 'a | b\n--- | ---\n1 | 2\n---\nEnd', text: 'a | b\n1 | 2\nEnd' },
  { markdown: '---\ntitle: Plan\n---\nEnd', text: 'title: Plan\nEnd' }
])('keeps --- a divider in $markdown', async ({ markdown, text }) => {
  const converted = await markdownToDocText(markdown)

  expect(converted.text).toBe(text)
  expect(converted.paragraphs.some((paragraph) => paragraph.heading)).toBe(false)
})
