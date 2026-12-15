import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { appendDoc } from './google-docs'

const unexpected = () => Promise.reject(new Error('Unexpected Google call'))

function docsApi(content: unknown[], send: GoogleApi['send'] = unexpected): GoogleApi {
  return {
    email: 'writer@example.test',
    get: unexpected,
    bytes: unexpected,
    find: async (_service, _url, read) =>
      read({ documentId: 'document-123456789012345', body: { content } }),
    send
  }
}

it('starts appended Markdown in a new paragraph after an image-only paragraph', async () => {
  const batches: unknown[] = []
  const api = docsApi(
    [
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
    ],
    async (_service, request, read) => {
      batches.push(request.json)
      const answer = read({ replies: [] })
      if (answer === null) {
        throw new Error('Unreadable Docs batch response')
      }
      return answer
    }
  )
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

it('refuses Markdown with no text instead of sending an empty batchUpdate range', async () => {
  const api = docsApi([
    {
      startIndex: 1,
      endIndex: 7,
      paragraph: { elements: [{ startIndex: 1, endIndex: 7, textRun: { content: 'Hello\n' } }] }
    }
  ])
  await expect(
    appendDoc(api, { ref: 'document-123456789012345', markdown: '---' })
  ).rejects.toThrow(
    new GoogleToolError('That Markdown has no text to add. Give text with --body or --body-file.')
  )
})
