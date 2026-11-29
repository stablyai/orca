import { describe, expect, it } from 'vitest'
import { botChatCloseMinutesLeft } from './bot-chat-auto-close-copy'

const CLOSES_AT = 1_000_000

describe('botChatCloseMinutesLeft', () => {
  it('rounds up to whole minutes and never says less than one, even past the deadline', () => {
    expect(botChatCloseMinutesLeft(CLOSES_AT, CLOSES_AT - 120_000)).toBe(2)
    expect(botChatCloseMinutesLeft(CLOSES_AT, CLOSES_AT - 61_000)).toBe(2)
    expect(botChatCloseMinutesLeft(CLOSES_AT, CLOSES_AT - 30_000)).toBe(1)
    expect(botChatCloseMinutesLeft(CLOSES_AT, CLOSES_AT + 5_000)).toBe(1)
  })
})
