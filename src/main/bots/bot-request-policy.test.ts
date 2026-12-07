import { describe, expect, it } from 'vitest'
import { botRequestRefusal } from './bot-request-policy'

const target = { id: 'bot-a', name: 'Alpha', paused: false }

describe('botRequestRefusal', () => {
  it('omits --chat suggestions from bot_self refusal when sending from a group room', () => {
    const inGroup = botRequestRefusal({
      enabled: true,
      target,
      senderBotId: target.id,
      toOtherChat: false,
      type: 'question',
      inGroup: true
    })
    expect(inGroup).toEqual({
      code: 'bot_self',
      message: 'You are already in that chat; nothing was sent. Do the work here.'
    })

    const standalone = botRequestRefusal({
      enabled: true,
      target,
      senderBotId: target.id,
      toOtherChat: false,
      type: 'question'
    })
    expect(standalone?.code).toBe('bot_self')
    expect(standalone?.message).toContain('--chat <id>')
    expect(standalone?.message).toContain('--chat new')
  })
})
