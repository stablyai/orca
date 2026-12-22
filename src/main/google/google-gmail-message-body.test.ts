import { expect, it } from 'vitest'
import { bodyParts, partText } from './google-gmail-message'

it('lets an HTML body through an empty plain alternative but keeps separately stored text', () => {
  const html = { mimeType: 'text/html', body: { data: 'PGI+UmVhZHk8L2I+' } }
  const plain = { mimeType: 'text/plain', body: { size: 0, data: '' } }
  const parts = bodyParts({ mimeType: 'multipart/alternative', parts: [plain, html] })
  expect(parts.map((part) => partText(part, part.body?.data))).toEqual(['Ready'])
  const stored = { mimeType: 'text/plain', body: { attachmentId: 'text' } }
  expect(bodyParts({ parts: [stored, html] })).toEqual([stored])
})
