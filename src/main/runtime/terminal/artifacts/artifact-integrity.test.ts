import { describe, expect, it } from 'vitest'
import { MOBILE_FILE_READ_MAX_BYTES } from '../../files/file-preview-budget'
import { truncateMobileFilePreview } from './artifact-integrity'

describe('truncateMobileFilePreview', () => {
  it('drops a multibyte character that straddles the byte cap instead of splitting it', () => {
    const content = `${'x'.repeat(MOBILE_FILE_READ_MAX_BYTES - 1)}日本`

    expect(truncateMobileFilePreview(content)).toEqual({
      content: 'x'.repeat(MOBILE_FILE_READ_MAX_BYTES - 1),
      truncated: true,
      byteLength: MOBILE_FILE_READ_MAX_BYTES + 5
    })
  })
})
