import { describe, expect, it } from 'vitest'
import { normalizeJiraAttachmentFilename } from './normalize-filename'

describe('jira attachment filename folding (NFC vs NFD)', () => {
  const NFC_CAFE = 'caf\u00e9.png'
  const NFD_CAFE = 'cafe\u0301.png'

  it('folds NFD spellings onto their NFC equivalent', () => {
    expect(normalizeJiraAttachmentFilename(NFD_CAFE)).toBe(
      normalizeJiraAttachmentFilename(NFC_CAFE)
    )
    expect(normalizeJiraAttachmentFilename(NFD_CAFE)).toBe('caf\u00e9.png')
  })

  it('still folds case and surrounding whitespace', () => {
    expect(normalizeJiraAttachmentFilename('  Screenshot.PNG ')).toBe('screenshot.png')
  })

  it('leaves plain ASCII filenames untouched', () => {
    expect(normalizeJiraAttachmentFilename('other.png')).toBe('other.png')
  })
})
