import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { appendDoc } from './google-docs'

it('starts appended Markdown after an object-only paragraph without restyling it', async () => {
  for (const { elements, endIndex, inserted, styleStart, tabId } of [
    {
      elements: [
        { startIndex: 1, endIndex: 2, inlineObjectElement: { inlineObjectId: 'image-1' } },
        { startIndex: 2, endIndex: 3, textRun: { content: '\n' } }
      ],
      endIndex: 3,
      inserted: '\nCaption',
      styleStart: 3,
      tabId: 'first-tab'
    },
    {
      elements: [
        { startIndex: 1, endIndex: 2, richLink: { richLinkId: 'file-1' } },
        { startIndex: 2, endIndex: 3, textRun: { content: '\n' } }
      ],
      endIndex: 3,
      inserted: '\nCaption',
      styleStart: 3
    },
    {
      elements: [{ startIndex: 1, endIndex: 8, textRun: { content: 'Before\n' } }],
      endIndex: 8,
      inserted: '\nCaption',
      styleStart: 8
    },
    {
      elements: [{ startIndex: 1, endIndex: 4, textRun: { content: '  \n' } }],
      endIndex: 4,
      inserted: 'Caption',
      styleStart: 3
    },
    {
      elements: [{ startIndex: 1, endIndex: 2, textRun: { content: '\n' } }],
      endIndex: 2,
      inserted: 'Caption',
      styleStart: 1
    }
  ]) {
    const body = { content: [{ startIndex: 1, endIndex, paragraph: { elements } }] }
    const batches: unknown[] = []
    const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
    const api: GoogleApi = {
      email: 'writer@example.test',
      get: unexpected,
      bytes: unexpected,
      find: async (_service, _url, read) =>
        read({
          documentId: 'document-123456789012345',
          ...(tabId ? { tabs: [{ tabProperties: { tabId }, documentTab: { body } }] } : { body })
        }),
      send: async (_service, request, read) => {
        batches.push(request.json)
        const answer = read({ replies: [] })
        if (answer === null) {
          throw new Error('Unreadable Docs batch response')
        }
        return answer
      }
    }
    await appendDoc(api, { ref: 'document-123456789012345', markdown: '# Caption' })
    const range = { startIndex: styleStart, endIndex: styleStart + 7, ...(tabId ? { tabId } : {}) }
    expect(batches).toEqual([
      {
        requests: [
          {
            insertText: {
              location: { index: endIndex - 1, ...(tabId ? { tabId } : {}) },
              text: inserted
            }
          },
          {
            updateParagraphStyle: {
              range,
              paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
              fields: 'namedStyleType'
            }
          },
          { deleteParagraphBullets: { range } },
          {
            updateTextStyle: {
              range,
              textStyle: {},
              fields: 'bold,italic,link,weightedFontFamily'
            }
          },
          {
            updateParagraphStyle: {
              range,
              paragraphStyle: { namedStyleType: 'HEADING_1' },
              fields: 'namedStyleType'
            }
          }
        ]
      }
    ])
  }
})
