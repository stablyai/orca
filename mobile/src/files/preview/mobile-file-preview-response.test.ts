import { describe, expect, it } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import { formatPreviewByteLength } from './mobile-file-preview-response'

describe('formatPreviewByteLength', () => {
  it('rolls a size that rounds to 1024 KB over to 1.0 MB', () => {
    expect(formatPreviewByteLength(1024 * 1024 - 513, translate, 'en')).toBe('1023 KB')
    expect(formatPreviewByteLength(1024 * 1024 - 512, translate, 'en')).toBe('1.0 MB')
  })
})
