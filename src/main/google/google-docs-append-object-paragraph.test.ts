import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { appendDoc } from './google-docs'

it('starts appended Markdown in a new paragraph after an image-only paragraph', async () => {
  const body = {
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
  const batches: unknown[] = []
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'writer@example.test',
    get: unexpected,
    bytes: unexpected,
    find: async (_service, _url, read) => read({ documentId: 'document-123456789012345', body }),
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
