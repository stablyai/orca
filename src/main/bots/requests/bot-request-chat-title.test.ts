import { describe, expect, it } from 'vitest'
import { botRequestChatTitle, botRequestSenderName } from './bot-request-view'
import {
  agentMessageSenderIsSelfNamed,
  resolveAgentMessageSenderName
} from '../../../shared/agent-session/view/messages/agent-message-presentation'

const FROM = 'orca_session_id:8fb529d4-a014-4a87-aa26-5a119c07a2c1'

const longSender = {
  fromBotId: null,
  fromBotName: 'A bot with an unusually long and descriptive name for reviews',
  fromPairedComputer: 'Review Laptop'
}

describe('request chat titles', () => {
  it('keeps the subject alone for a request to the same bot', () => {
    expect(
      botRequestChatTitle(
        { fromBotId: 'docs', fromBotName: 'Docs' },
        FROM,
        'docs',
        'Update the docs'
      )
    ).toBe('Update the docs')
  })

  it('keeps room for a subject when the sender name is long', () => {
    expect(
      botRequestChatTitle(
        longSender,
        FROM,
        'docs',
        'Urgent review: release your completed retained workers'
      )
    ).toBe('A bot with an unusually long and…: Urgent review: release your completed…')
  })

  it('clips subjects with no usable word boundaries within the title budget', () => {
    const sender = { fromBotId: 'ranger', fromBotName: 'Ranger' }
    expect(
      botRequestChatTitle(sender, FROM, 'docs', `https://example.com/${'a'.repeat(120)}`)
    ).toBe(`Ranger: https://example.com/${'a'.repeat(51)}…`)
    expect(botRequestChatTitle(sender, FROM, 'docs', '审查'.repeat(60))).toBe(
      `Ranger: ${'审查'.repeat(35)}审…`
    )
  })
})

describe('paired senders saved before one field named them', () => {
  it('reads a saved paired server sender as an agent there', () => {
    const saved = { fromBotId: null, fromBotName: null, fromPairedServer: 'Build Box' }
    expect(botRequestSenderName(saved, FROM)).toBe('an agent on Build Box')
    expect(botRequestSenderName({ ...saved, fromPairedServer: '' }, FROM)).toBe(
      'an agent on another computer'
    )
    expect(botRequestChatTitle(saved, FROM, 'docs', 'Where is the install guide?')).toBe(
      'an agent on Build Box: Where is the install guide?'
    )
  })

  it('reads a saved paired computer sender, named or not', () => {
    const saved = { fromBotId: null, fromBotName: 'Ranger', fromComputer: 'Review Laptop' }
    expect(botRequestSenderName(saved, FROM)).toBe('Ranger on Review Laptop')
    expect(botRequestSenderName({ ...saved, fromBotName: null, fromComputer: null }, FROM)).toBe(
      'an agent on another computer'
    )
    expect(botRequestChatTitle(saved, FROM, 'docs', 'Review the sidebar')).toBe(
      'Ranger on Review Laptop: Review the sidebar'
    )
  })

  it('names a sender that is no bot by its mail address, in the chat row and the payload', () => {
    for (const [from, name] of [
      ['qa-gate', 'qa-gate'],
      ['dispatch:ctx_8ab6b261b459', 'ctx_8ab6b261b459'],
      [FROM, '8fb529d4']
    ] as const) {
      expect(resolveAgentMessageSenderName({ localChat: false, address: from })).toBe(name)
    }
    const local = { fromBotName: null }
    expect(botRequestSenderName(local, 'qa-gate on call')).toBe('qa-gate on call')
    expect(botRequestSenderName(local, 'unknown on call')).toBe('unknown on call')
    const paired = { ...local, fromPairedComputer: 'Build Box' }
    expect(botRequestSenderName(paired, 'qa-gate on Build Box')).toBe('qa-gate on Build Box')
    // An id Orca gave its own agent names no one, so the bot still reads whose agent it is.
    expect(botRequestSenderName(local, FROM)).toBe("your owner's agent")
    expect(botRequestSenderName(local, 'term_9f3c')).toBe("your owner's agent")
    expect(botRequestSenderName(local, 'unknown')).toBe("your owner's agent")
    expect(resolveAgentMessageSenderName({ localChat: false, address: `${FROM} on Box` })).toBe(
      '8fb529d4 on Box'
    )
    expect(botRequestSenderName({ fromBotName: 'Docs' }, 'qa-gate')).toBe('Docs')
  })

  it('marks a sender that named itself, never an Orca agent, with a command icon', () => {
    const marked = (address: string) =>
      agentMessageSenderIsSelfNamed({
        party: { address, terminalHandle: null, orcaSessionId: null }
      })
    expect(marked('qa-gate')).toBe(true)
    expect(marked('qa-gate on Build Box')).toBe(true)
    for (const address of [
      FROM,
      'term_9f3c',
      'dispatch:ctx_8ab6b261b459',
      'run:run_1',
      'unknown',
      'unknown on Build Box',
      'Review team on Build Box'
    ]) {
      expect(marked(address)).toBe(false)
    }
  })
})
