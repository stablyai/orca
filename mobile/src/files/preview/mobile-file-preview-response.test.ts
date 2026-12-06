import { describe, expect, it } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import { formatPreviewByteLength, previewErrorFromRefusal } from './mobile-file-preview-response'

describe('formatPreviewByteLength', () => {
  it('rolls a size that rounds to 1024 KB over to 1.0 MB', () => {
    expect(formatPreviewByteLength(1024 * 1024 - 513, translate, 'en')).toBe('1023 KB')
    expect(formatPreviewByteLength(1024 * 1024 - 512, translate, 'en')).toBe('1.0 MB')
  })
})

describe('previewErrorFromRefusal', () => {
  it.each(['binary_file', 'file_too_large'])('keeps a missing %s.txt retryable', (code) => {
    expect(
      previewErrorFromRefusal({
        code: 'runtime_error',
        message: `ENOENT: no such file or directory, open 'workspace/${code}.txt'`
      })
    ).not.toHaveProperty('unavailable')
  })

  it.each(['binary_file', 'file_too_large'])('suppresses retry for a %s refusal', (code) => {
    expect(
      previewErrorFromRefusal({ code, message: 'This file cannot be previewed' })
    ).toMatchObject({ status: 'error', unavailable: true })
    expect(previewErrorFromRefusal({ code: 'runtime_error', message: code })).toMatchObject({
      status: 'error',
      unavailable: true
    })
  })
})
