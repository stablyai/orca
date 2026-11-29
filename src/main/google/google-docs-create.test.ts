import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { createDoc } from './google-docs'

it("returns the created doc after parsing Drive's partial response", async () => {
  const file = {
    id: 'document-123456789012345',
    name: 'Quarterly plan',
    mimeType: 'application/vnd.google-apps.document',
    webViewLink: 'https://docs.google.com/document/d/document-123456789012345/edit'
  }
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'writer@example.com',
    get: unexpected,
    find: unexpected,
    bytes: unexpected,
    send: async (_service, request, read) => {
      const fields = new URL(request.url).searchParams.get('fields')?.split(',') ?? []
      const body = Object.fromEntries(Object.entries(file).filter(([key]) => fields.includes(key)))
      const answer = read(body)
      if (answer === null) {
        throw new Error('Unreadable creation response')
      }
      return answer
    }
  }

  await expect(
    createDoc(api, { title: 'Quarterly plan', markdown: '# Q4 plan\nThe next milestone.' })
  ).resolves.toEqual({
    account: 'writer@example.com',
    id: 'document-123456789012345',
    title: 'Quarterly plan',
    link: 'https://docs.google.com/document/d/document-123456789012345/edit',
    done: 'Created'
  })
})
