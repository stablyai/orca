import { expect, it } from 'vitest'
import type { GoogleApi } from '../google-api-client'
import { appendDoc } from './google-docs'

const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
const DOC_ID = 'document-123456789012345'

function docsApi(document: Record<string, unknown>, batches: unknown[]): GoogleApi {
  return {
    email: 'writer@example.test',
    get: unexpected,
    bytes: unexpected,
    find: async (_service, _url, read) => read({ documentId: DOC_ID, ...document }),
    send: async (_service, request, read) => {
      batches.push(request.json)
      const answer = read({ replies: [] })
      if (answer === null) {
        throw new Error('Unreadable Docs batch response')
      }
      return answer
    }
  }
}

it('starts appended Markdown in a new paragraph after an image-only paragraph', async () => {
  const batches: unknown[] = []
  const api = docsApi(
    {
      body: {
        content: [
          {
            startIndex: 1,
            endIndex: 3,
            paragraph: {
              elements: [
                { startIndex: 1, endIndex: 2, inlineObjectElement: { inlineObjectId: 'image-1' } },
                { startIndex: 2, endIndex: 3, textRun: { content: '\n' } }
              ]
            }
          }
        ]
      }
    },
    batches
  )
  await appendDoc(api, { ref: DOC_ID, markdown: '# Caption' })
  expect(batches).toEqual([
    {
      requests: expect.arrayContaining([
        { insertText: { location: { index: 2 }, text: '\nCaption' } },
        {
          updateParagraphStyle: {
            range: { startIndex: 3, endIndex: 10 },
            paragraphStyle: { namedStyleType: 'HEADING_1' },
            fields: 'namedStyleType'
          }
        }
      ])
    }
  ])
})

it('uses the linked tab body and targets every append request at that tab', async () => {
  const batches: unknown[] = []
  const tab = (tabId: string, text: string) => ({
    tabProperties: { tabId },
    documentTab: {
      body: {
        content: [
          { endIndex: text.length + 1, paragraph: { elements: [{ textRun: { content: text } }] } }
        ]
      }
    }
  })
  const api = docsApi(
    { tabs: [tab('t.0', 'Overview\n'), tab('t.release', 'Release notes\n')] },
    batches
  )
  const link = `https://docs.google.com/document/d/${DOC_ID}/edit?tab=t.release`
  await appendDoc(api, { ref: link, markdown: '**Ready**' })

  expect(batches[0]).toEqual({
    requests: [
      { insertText: { location: { index: 14, tabId: 't.release' }, text: '\nReady' } },
      { deleteParagraphBullets: { range: { startIndex: 15, endIndex: 20, tabId: 't.release' } } },
      {
        updateParagraphStyle: {
          range: { startIndex: 15, endIndex: 20, tabId: 't.release' },
          paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
          fields: 'namedStyleType,indentFirstLine,indentStart'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 15, endIndex: 20, tabId: 't.release' },
          textStyle: {},
          fields:
            'bold,italic,underline,strikethrough,smallCaps,baselineOffset,foregroundColor,backgroundColor,link,weightedFontFamily'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 15, endIndex: 20, tabId: 't.release' },
          textStyle: { bold: true },
          fields: 'bold'
        }
      }
    ]
  })
  const driveLink = `https://drive.google.com/open?id=${DOC_ID}&tab=t.release`
  await appendDoc(api, { ref: driveLink, markdown: '**Ready**' })
  expect(batches[1]).toEqual(batches[0])
  await appendDoc(api, { ref: `${link}).`, markdown: '**Ready**' })
  expect(batches[2]).toEqual(batches[0])

  await appendDoc(api, { ref: link.replace('t.release', 't.deleted'), markdown: 'Ready' })
  expect(batches[3]).toMatchObject({
    requests: expect.arrayContaining([
      { insertText: { location: { index: 1, tabId: 't.deleted' }, text: 'Ready' } }
    ])
  })
  expect(JSON.stringify(batches)).not.toContain('t.0')
})
