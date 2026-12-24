import { expect, it } from 'vitest'
import { DocumentSchema, renderDocument } from './google-docs-text'

it('keeps a table row on one line when a cell has a line break', () => {
  const paragraph = (content: string) => ({ paragraph: { elements: [{ textRun: { content } }] } })
  const row = (...cells: string[]) => ({
    tableCells: cells.map((content) => ({ content: [paragraph(content)] }))
  })
  const doc = DocumentSchema.parse({
    documentId: 'launch-plan',
    body: {
      content: [
        paragraph('Launch\u000bplan\n'),
        {
          table: {
            tableRows: [
              row('Task\n', 'Notes\n', 'Owner\n'),
              row('Beta\n', 'Invite 20 teams\u000bCollect feedback\n', 'Ada\n')
            ]
          }
        }
      ]
    }
  })

  expect(renderDocument(doc).text).toBe(
    [
      'Launch',
      'plan',
      '| Task | Notes | Owner |',
      '| --- | --- | --- |',
      '| Beta | Invite 20 teams<br>Collect feedback | Ada |'
    ].join('\n')
  )
})
