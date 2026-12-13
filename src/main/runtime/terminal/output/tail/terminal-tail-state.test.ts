import { describe, expect, it } from 'vitest'
import { MAX_PREVIEW_CHARS } from './terminal-tail-limits'
import { buildPreview } from './terminal-tail-state'

describe('buildPreview', () => {
  it('does not start the kept tail on the low half of an emoji (#54245)', () => {
    const input = `aaaa\u{1F642}${'z'.repeat(MAX_PREVIEW_CHARS - 1)}`

    expect(buildPreview([input], '')).toBe('z'.repeat(MAX_PREVIEW_CHARS - 1))
  })
})
