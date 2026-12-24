import { expect, it } from 'vitest'
import { canReusePdfDocument } from './pdf-document-source-identity'

it('reuses only the same loaded base64 document with a live session', () => {
  const previous = { content: 'synthetic-a' }
  expect(canReusePdfDocument(previous, { content: 'synthetic-a' }, true)).toBe(true)
  expect(canReusePdfDocument(previous, { content: 'synthetic-b' }, true)).toBe(false)
  expect(canReusePdfDocument(previous, { content: 'synthetic-a' }, false)).toBe(false)
  expect(
    canReusePdfDocument(
      { content: '', src: 'orca-media://old' },
      { content: '', src: 'orca-media://old' },
      true
    )
  ).toBe(false)
})
