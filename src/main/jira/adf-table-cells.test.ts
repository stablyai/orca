import { expect, it } from 'vitest'
import { adfToMarkdownText } from './adf-markdown'
import { markdownToAdf } from './markdown-adf'

const text = (value: string, ...marks: string[]) => ({
  type: 'text',
  text: value,
  marks: marks.map((type) => ({ type }))
})
const paragraph = (...content: unknown[]) => ({ type: 'paragraph', content })
const item = (...content: unknown[]) => ({ type: 'listItem', content })
const cell = (content: unknown[], attrs: Record<string, number> = {}) => ({
  type: 'tableCell',
  attrs,
  content
})
const words = (value: string, attrs?: Record<string, number>) =>
  cell([paragraph(text(value))], attrs)
const table = (...rows: unknown[][]) => ({
  type: 'doc',
  content: [{ type: 'table', content: rows.map((content) => ({ type: 'tableRow', content })) }]
})

it('keeps the columns of a Jira table whose cells hold lists, paragraphs, code or images', () => {
  const steps = {
    type: 'orderedList',
    content: [
      item(paragraph(text('Open a|b')), {
        type: 'bulletList',
        content: [item(paragraph(text('as admin')))]
      }),
      item(paragraph(text('Save')))
    ]
  }
  const doc = table(
    [words('Case'), words('Steps'), words('Result')],
    [words('Login'), cell([paragraph(text('Do:')), steps]), words('Signed in')],
    [
      cell([{ type: 'heading', attrs: { level: 3 }, content: [text('Export')] }]),
      cell([{ type: 'codeBlock', content: [text('orca a | b\n\norca c')] }]),
      cell([{ type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm1' } }] }])
    ]
  )
  expect(adfToMarkdownText(doc, { resolveMedia: ({ id }) => `![shot](jira:${id})` })).toBe(
    [
      '| Case | Steps | Result |',
      '| - | - | - |',
      '| Login | Do:<br>1. Open a\\|b<br>\u00a0\u00a0\u00a0- as admin<br>2. Save | Signed in |',
      '| **Export** | `orca a \\| b`<br><br>`orca c` | ![shot](jira:m1) |'
    ].join('\n')
  )
})

it('keeps values under their own heading beside merged Jira cells', () => {
  const doc = table(
    [words('Area'), words('Platforms', { colspan: 2 }), words('Owner')],
    [words('Chat', { rowspan: 2 }), words('macOS'), words('yes'), words('Ana', { rowspan: 2 })],
    [words('Linux'), words('no')],
    [words('Files'), words('Windows'), words('yes'), words('Bo')]
  )
  expect(adfToMarkdownText(doc)).toBe(
    [
      '| Area | Platforms | | Owner |',
      '| - | - | - | - |',
      '| Chat | macOS | yes | Ana |',
      '| | Linux | no | |',
      '| Files | Windows | yes | Bo |'
    ].join('\n')
  )
})

it('keeps CRLF text and code with an escaped pipe inside their Jira table cell', async () => {
  const code = { type: 'codeBlock', content: [text('grep a\\|b\r\ndone')] }
  const markdown = adfToMarkdownText(table([words('a\r\nb'), cell([code]), words('OK')]))
  expect(markdown).toBe('| a<br>b | grep a\\\\\\|b<br>`done` | OK |\n| - | - | - |')
  expect(await markdownToAdf(markdown)).toMatchObject({
    content: [
      {
        type: 'table',
        content: [
          {
            content: [
              {},
              {
                content: [
                  {
                    content: [
                      { type: 'text', text: 'grep a\\|b' },
                      { type: 'hardBreak' },
                      { type: 'text', text: 'done', marks: [{ type: 'code' }] }
                    ]
                  }
                ]
              },
              { content: [paragraph({ type: 'text', text: 'OK' })] }
            ]
          }
        ]
      }
    ]
  })
})

it('shows merged Jira cells as text when their rows do not line up', () => {
  const doc = table(
    [words('A'), words('B'), words('C', { rowspan: 2 })],
    [words('D')],
    [words('1'), words('2'), words('3')]
  )
  expect(adfToMarkdownText(doc)).toBe('A\n\nB\n\nC\n\nD\n\n1\n\n2\n\n3')
})
