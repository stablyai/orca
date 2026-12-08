import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { readDoc } from './google-docs'

const paragraph = (content: string) => ({
  paragraph: { elements: [{ textRun: { content } }] }
})
const referenced = (id: string) => ({
  paragraph: {
    elements: [
      { textRun: { content: 'Revenue grew 12%' } },
      { footnoteReference: { footnoteId: id, footnoteNumber: '1' } },
      { textRun: { content: '.\n' } }
    ]
  }
})
const unexpected = () => Promise.reject(new Error('Unexpected Google call'))

it('reads referenced footnote text without mixing definitions from different tabs', async () => {
  const api: GoogleApi = {
    email: 'reader@example.com',
    find: async (_service, _href, read) =>
      read({
        documentId: 'document-1234567890',
        tabs: [
          {
            tabProperties: { tabId: 'summary', title: 'Summary' },
            documentTab: {
              body: { content: [referenced('note-a')] },
              footnotes: {
                'note-a': {
                  content: [
                    paragraph('Excludes returns.\n'),
                    paragraph('Source: Annual report, p. 42.\n')
                  ]
                }
              }
            },
            childTabs: [
              {
                tabProperties: { tabId: 'detail', title: 'Detail' },
                documentTab: {
                  body: { content: [referenced('note-b')] },
                  footnotes: { 'note-b': { content: [paragraph('Amounts are in USD.\n')] } }
                }
              }
            ]
          }
        ]
      }),
    get: async (_service, _href, read) => {
      const answer = read({ comments: [] })
      if (answer === null) {
        throw new Error('Unreadable comments')
      }
      return answer
    },
    send: unexpected,
    bytes: unexpected
  }
  const view = await readDoc(api, { ref: 'document-1234567890' })
  expect(view.text).toBe(
    '=== Tab: Summary ===\nRevenue grew 12%[^1-1].\n\n' +
      '[^1-1]: Excludes returns.\n    Source: Annual report, p. 42.\n\n' +
      '=== Tab: Detail ===\nRevenue grew 12%[^2-1].\n\n' +
      '[^2-1]: Amounts are in USD.'
  )
})
