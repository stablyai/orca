import { describe, expect, it } from 'vitest'
import { formatAttached, formatOffered } from './bot-reply-format'

describe('formatAttached', () => {
  it('says it, not they, when Quibo could not confirm one queued file', () => {
    expect(
      formatAttached({ files: 1, posts: 1, place: '#general', queued: true, unconfirmed: true })
    ).toBe(
      "The file went to Quibo Cloud, which posts it to #general shortly. Quibo couldn't confirm it posted; read the thread before sending it again."
    )
  })

  it('keeps they for several queued files', () => {
    expect(
      formatAttached({ files: 2, posts: 1, place: '#general', queued: true, unconfirmed: true })
    ).toBe(
      "2 files went to Quibo Cloud, which posts them to #general shortly. Quibo couldn't confirm they posted; read the thread before sending them again."
    )
  })
})

describe('formatOffered', () => {
  it('says 1 button for a reply offering one choice', () => {
    expect(formatOffered({ choices: 1, place: '#general' }).split('\n')[0]).toBe(
      'Posted to #general with 1 button.'
    )
    expect(formatOffered({ choices: 1, place: '#general', queued: true }).split('\n')[0]).toBe(
      'Sent with 1 button; Quibo Cloud will post it to #general.'
    )
  })

  it('keeps buttons for several choices', () => {
    expect(formatOffered({ choices: 2, place: '#general' }).split('\n')[0]).toBe(
      'Posted to #general with 2 buttons.'
    )
  })
})
