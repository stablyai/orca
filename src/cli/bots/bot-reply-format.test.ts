import { describe, expect, it } from 'vitest'
import { formatAttached } from './bot-reply-format'

describe('formatAttached', () => {
  it('says it, not they, when Orca could not confirm one queued file', () => {
    expect(
      formatAttached({ files: 1, posts: 1, place: '#general', queued: true, unconfirmed: true })
    ).toBe(
      "The file went to Orca Cloud, which posts it to #general shortly. Orca couldn't confirm it posted; read the thread before sending it again."
    )
  })

  it('keeps they for several queued files', () => {
    expect(
      formatAttached({ files: 2, posts: 1, place: '#general', queued: true, unconfirmed: true })
    ).toBe(
      "2 files went to Orca Cloud, which posts them to #general shortly. Orca couldn't confirm they posted; read the thread before sending them again."
    )
  })
})
