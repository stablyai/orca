import { expect, it } from 'vitest'
import type { GoogleApi } from '../google-api-client'
import { commentOnDoc, replaceInDoc } from './google-docs'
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

const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
const readOnly = (doc: unknown): GoogleApi => ({
  email: 'writer@example.com',
  get: unexpected,
  bytes: unexpected,
  send: unexpected,
  find: async (_service, _url, read) => read(doc)
})

it('says a replacement copied across a cell line break spans a line break', async () => {
  await expect(
    replaceInDoc(readOnly(launchPlan), {
      ref: 'launch-plan-1234567890',
      pairs: [{ old: 'Invite 20 teams<br>Collect feedback', new: 'Invite 30 teams' }]
    })
  ).rejects.toThrow('spans a line break; replace one paragraph at a time.')
})

it('never edits literal <br> text for a quote that also matches a cell line break', async () => {
  const quote = 'Invite 20 teams<br>Collect feedback'
  const api = readOnly({
    ...launchPlan,
    body: { content: [...launchPlan.body.content, paragraph(`${quote}\n`)] }
  })
  const ref = launchPlan.documentId

  await expect(replaceInDoc(api, { ref, pairs: [{ old: quote, new: 'x' }] })).rejects.toThrow(
    'spans a line break'
  )
  await expect(commentOnDoc(api, { ref, on: quote, text: 'Which?' })).rejects.toThrow(
    'is in the doc 2 times'
  )
})

it('counts a cell that mixes literal <br> text and a line break as a match', async () => {
  const quote = 'Alpha<br>Beta<br>Gamma'
  const ref = launchPlan.documentId
  const mixed = 'Alpha<br>Beta\u000bGamma\n'
  const docWith = (cells: string[], ...after: string[]) =>
    readOnly({
      documentId: ref,
      body: {
        content: [{ table: { tableRows: [row(...cells)] } }, ...after.map(paragraph)]
      }
    })

  await expect(
    commentOnDoc(docWith([mixed, 'Alpha\u000bBeta\u000bGamma\n']), {
      ref,
      on: quote,
      text: 'Which?'
    })
  ).rejects.toThrow('is in the doc 2 times')
  await expect(
    replaceInDoc(docWith([mixed], `${quote}\n`), { ref, pairs: [{ old: quote, new: 'x' }] })
  ).rejects.toThrow('spans a line break')
})
