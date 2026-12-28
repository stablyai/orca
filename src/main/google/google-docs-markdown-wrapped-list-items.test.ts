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

it('keeps the written numbers of a list that nested bullets, code or a divider interrupt', async () => {
  const { text, paragraphs } = await markdownToDocText(
    ['1. Install', '   - Node', '2. Build', '   ```', '   make', '   ```', '3. Test']
      .concat('4. Ship', '', '---', '', '1. Rest')
      .join('\n')
  )

  expect(text).toBe('Install\n\tNode\n2. Build\nmake\n3. Test\n4. Ship\nRest')
  expect(paragraphs.map(({ list, indentLevel }) => list ?? indentLevel)).toEqual([
    'numbered',
    'bullet',
    0,
    undefined,
    0,
    0,
    'numbered'
  ])
})

it.each([
  ['  On a Mac:', 'On a Mac:\n\tBrew'],
  ['* * *', 'Run\n1. Brew']
])('counts from 1 again after %j ends the list above', async (end, shown) => {
  const { text } = await markdownToDocText(
    ['- Linux', '  1. Install', '  2. Run', '', end, '', '  1. Brew'].join('\n')
  )

  expect(text.endsWith(shown)).toBe(true)
})

it.each([
  '1.  Run\n\n   Note\n\n1. Brew',
  '10. Run\n\n   Note\n\n1. Brew',
  '1. Run\n\n   Note\n\n1) Brew'
])('starts a new list at 1 after a note that %j leaves outside the item', async (markdown) => {
  const { text, paragraphs } = await markdownToDocText(markdown)

  expect(text.endsWith('Note\nBrew')).toBe(true)
  expect(paragraphs.at(-1)?.list).toBe('numbered')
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

it.each([
  ['Exclude dist/** and\nbuild/** from lint.', 'Exclude dist/** and build/** from lint.'],
  ['- Pass **args to the\n  inner **rest call', 'Pass **args to the inner **rest call'],
  [
    'Call f(*args) or f(**opts)\nand g(*args) or g(**opts)',
    'Call f(*args) or f(**opts) and g(*args) or g(**opts)'
  ],
  ['Takes **kwargs and\nforwards "**kwargs" on', 'Takes **kwargs and forwards "**kwargs" on'],
  ['Pass **kwargs and\nset x=**opts', 'Pass **kwargs and set x=**opts'],
  ['Match src/*.ts and\nfoo.*bar', 'Match src/*.ts and foo.*bar'],
  ['Pass **kwargs and\nadd 2*3', 'Pass **kwargs and add 2*3']
])('keeps literal stars on both sides of a wrap: %j', async (markdown, expected) => {
  const { text, spans } = await markdownToDocText(markdown)

  expect(text).toBe(expected)
  expect(spans).toEqual([])
})

it('styles only the closed text when a literal marker is on the line above', async () => {
  const { text, spans } = await markdownToDocText('Put it in **kwargs and\nset "**Name**" first.')

  expect(text).toBe('Put it in **kwargs and set "Name" first.')
  expect(spans).toEqual([{ start: 28, end: 32, bold: true }])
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

it('separates table rows without outer pipes and resumes wrapping after the table', async () => {
  const { text, paragraphs } = await markdownToDocText(
    'Items\nItem | Qty\n--- | ---\nA | 1\nB | 2\nshort\n---\n\nX | Y\ncontinues'
  )
  expect(text).toBe('Items\nItem | Qty\nA | 1\nB | 2\nshort\nX | Y continues')
  expect(paragraphs.some((paragraph) => paragraph.heading)).toBe(false)
})

it('skips only the header separator and keeps dash-only table body rows', async () => {
  const { text } = await markdownToDocText(
    [
      '| A | B | C |',
      '| --- | --- | --- |',
      '| - | - | - |',
      '| 1 | 2 | 3 |',
      '| --- | --- | --- |'
    ].join('\n')
  )

  expect(text).toBe('| A | B | C |\n| - | - | - |\n| 1 | 2 | 3 |\n| --- | --- | --- |')

  const headerless = await markdownToDocText('Totals | Q1\n| | |\n|---|---|\n| a | b |')
  expect(headerless.text).toBe('Totals | Q1\n| a | b |')
})

it('keeps a dash-only row without outer pipes as table data', async () => {
  const { text, paragraphs } = await markdownToDocText('A | B\n--- | ---\n- | -\nx | y')

  expect(text).toBe('A | B\n- | -\nx | y')
  expect(paragraphs.map(({ list }) => list)).toEqual([undefined, undefined, undefined])
})

it('preserves consecutive dash-only rows until a real bullet starts a list', async () => {
  const { text, paragraphs } = await markdownToDocText(
    'A | B\n--- | ---\n- | -\n--- | ---\n- | -\n- Compare\n  x | y'
  )

  expect(text).toBe('A | B\n- | -\n--- | ---\n- | -\nCompare x | y')
  expect(paragraphs.map(({ list }) => list)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    'bullet'
  ])
})
