import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { replaceInDoc } from './google-docs'
import { DocumentSchema, renderDocument } from './google-docs-text'

const paragraph = (content: string) => ({ paragraph: { elements: [{ textRun: { content } }] } })
const row = (...cells: string[]) => ({
  tableCells: cells.map((content) => ({ content: [paragraph(content)] }))
})
const launchPlan = {
  documentId: 'launch-plan-1234567890',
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
}

it('keeps a table row on one line when a cell has a line break', () => {
  expect(renderDocument(DocumentSchema.parse(launchPlan)).text).toBe(
    [
      'Launch',
      'plan',
      '| Task | Notes | Owner |',
      '| --- | --- | --- |',
      '| Beta | Invite 20 teams<br>Collect feedback | Ada |'
    ].join('\n')
  )
})

it('says a replacement copied across a cell line break spans a line break', async () => {
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'writer@example.com',
    get: unexpected,
    bytes: unexpected,
    send: unexpected,
    find: async (_service, _url, read) => read(launchPlan)
  }

  await expect(
    replaceInDoc(api, {
      ref: 'launch-plan-1234567890',
      pairs: [{ old: 'Invite 20 teams<br>Collect feedback', new: 'Invite 30 teams' }]
    })
  ).rejects.toThrow('spans a line break; replace one paragraph at a time.')
})
