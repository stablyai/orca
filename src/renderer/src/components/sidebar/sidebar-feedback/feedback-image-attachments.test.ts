import { describe, expect, it } from 'vitest'
import { formatFeedbackImageSize, readFeedbackImageFiles } from './feedback-image-attachments'

function unsupportedFiles(count: number): File[] {
  return Array.from(
    { length: count },
    (_, index) => new File(['heic'], `IMG_000${index + 1}.HEIC`, { type: 'image/heic' })
  )
}

describe('readFeedbackImageFiles', () => {
  it('uses the singular when one more image is left out of the listed errors', async () => {
    const { errors } = await readFeedbackImageFiles(unsupportedFiles(5), 0)

    expect(errors).toHaveLength(5)
    expect(errors.at(-1)).toBe('1 additional image could not be attached.')
  })
})

describe('formatFeedbackImageSize', () => {
  it('switches to megabytes once the size rounds to 1024 KB', () => {
    expect(formatFeedbackImageSize(1024 * 1024 - 513)).toBe('1023 KB')
    expect(formatFeedbackImageSize(1024 * 1024 - 512)).toBe('1.0 MB')
    expect(formatFeedbackImageSize(1024 * 1024 - 1)).toBe('1.0 MB')
  })
})
