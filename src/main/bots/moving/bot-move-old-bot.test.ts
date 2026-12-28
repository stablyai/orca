import { describe, expect, it } from 'vitest'
import { botRequestRefusal } from '../requests/bot-request-policy'
import type { BotMove } from '../../../shared/bots/moving/bot-move'

const old: BotMove = {
  id: 'm',
  role: 'old',
  peer: 'host-b',
  peerBot: 'reviewer',
  startedAt: 0,
  before: { name: 'reviewer', paused: false },
  packedAt: 0
}

describe('the old bot', () => {
  it('takes only questions, from its owner’s agents and the new bot', () => {
    const target = { id: 'b', name: 'reviewer (old)', paused: true, move: old }
    const refusal = (mail: {
      type: string
      senderBotId?: string
      pairedSenderBot?: string | null
    }) =>
      botRequestRefusal({
        enabled: true,
        target,
        senderBotId: mail.senderBotId ?? null,
        toOtherChat: false,
        type: mail.type,
        pairedSenderBot: mail.pairedSenderBot ?? null
      })?.code ?? null
    expect(refusal({ type: 'question' })).toBeNull()
    expect(refusal({ type: 'question', pairedSenderBot: 'reviewer' })).toBeNull()
    expect(refusal({ type: 'handoff' })).toBe('bot_moved')
    expect(refusal({ type: 'question', senderBotId: 'other-bot' })).toBe('bot_moved')
    expect(refusal({ type: 'question', pairedSenderBot: 'someone' })).toBe('bot_moved')
    // A paired computer's agent that isn't a bot.
    expect(refusal({ type: 'question', pairedSenderBot: '' })).toBe('bot_moved')
    expect(
      botRequestRefusal({
        enabled: true,
        target,
        senderBotId: 'x',
        toOtherChat: false,
        type: 'handoff'
      })?.message
    ).toContain('--on host-b')
    // A computer name with a space stays one argument.
    expect(
      botRequestRefusal({
        enabled: true,
        target: { ...target, move: { ...old, peer: 'Work Laptop' } },
        senderBotId: 'x',
        toOtherChat: false,
        type: 'handoff'
      })?.message
    ).toContain('--on "Work Laptop"')
  })

  it('while moving in, takes only the old bot’s questions', () => {
    const target = {
      id: 'n',
      name: 'reviewer',
      paused: true,
      move: { ...old, role: 'moving' as const, peer: 'host-a', peerBot: 'reviewer (old)' }
    }
    const code = (senderBotId: string | null, pairedSenderBot: string | null) =>
      botRequestRefusal({
        enabled: true,
        target,
        senderBotId,
        toOtherChat: false,
        type: 'question',
        pairedSenderBot
      })?.code ?? null
    expect(code(null, 'reviewer (old)')).toBeNull()
    expect(code(null, null)).toBe('bot_moved')
    expect(code('other-bot', null)).toBe('bot_moved')
  })
})
