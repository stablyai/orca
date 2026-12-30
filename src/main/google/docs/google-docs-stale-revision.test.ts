import { expect, it } from 'vitest'
import { z } from 'zod'
import { GoogleToolError, type GoogleApi } from '../google-api-client'
import { replaceInDoc } from './google-docs'

const ReplaceBatchSchema = z.object({
  writeControl: z.object({ requiredRevisionId: z.string().optional() }).optional(),
  requests: z.array(
    z.object({
      replaceAllText: z.object({
        containsText: z.object({ text: z.string() }),
        replaceText: z.string()
      })
    })
  )
})

it('leaves a collaborator edit untouched when it invalidates the replacement preflight', async () => {
  let saved = 'one\n'
  let revision = 'read-revision'
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'writer@example.com',
    get: unexpected,
    bytes: unexpected,
    find: async (_service, _url, read) => {
      const snapshot = read({
        documentId: 'document-123456789012345',
        revisionId: revision,
        body: {
          content: [{ paragraph: { elements: [{ startIndex: 1, textRun: { content: saved } }] } }]
        }
      })
      // The document gains another match after Orca reads its snapshot, before the write.
      saved = 'one one\n'
      revision = 'collaborator-revision'
      return snapshot
    },
    send: async (_service, request, read) => {
      const batch = ReplaceBatchSchema.parse(request.json)
      if (
        batch.writeControl?.requiredRevisionId &&
        batch.writeControl.requiredRevisionId !== revision
      ) {
        throw new GoogleToolError(
          'The provided revision ID does not match the current revision.',
          400
        )
      }
      for (const { replaceAllText } of batch.requests) {
        saved = saved.replaceAll(replaceAllText.containsText.text, replaceAllText.replaceText)
      }
      const answer = read({ replies: [{ replaceAllText: { occurrencesChanged: 2 } }] })
      if (answer === null) {
        throw new Error('Unreadable batch response')
      }
      return answer
    }
  }

  await expect(
    replaceInDoc(api, {
      ref: 'document-123456789012345',
      pairs: [{ old: 'one', new: 'two' }]
    })
  ).rejects.toThrow('The provided revision ID does not match the current revision.')
  expect(saved).toBe('one one\n')
})
