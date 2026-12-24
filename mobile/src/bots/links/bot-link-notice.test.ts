import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { BotLinkComputerAnswer } from './bot-link-host-reads'
import type { BotLinkTarget } from './bot-link-target'
import { botLinkUpdateHostId, botLinkUpdatePress } from './bot-link-notice'
import { clearBotLink, publishBotLink, readPendingBotLink } from './pending-bot-link'

const TARGET = { kind: 'bot', botId: 'b1' } satisfies BotLinkTarget

function computer(executionHost: ExecutionHostId, serverLabel?: string): BotLinkComputerAnswer {
  return {
    key: `paired-1:${executionHost}`,
    pairedHostId: 'paired-1',
    executionHost,
    serverLabel,
    answer: { kind: 'no-capability' }
  }
}

describe('botLinkUpdateHostId', () => {
  it('targets the paired computer only when it serves the link or runs the bot, never by server label', () => {
    const relayedServers = [
      computer('runtime:srv-1', ''),
      computer('runtime:srv-1', '   '),
      computer('runtime:srv-1', 'Build box')
    ]
    for (const server of relayedServers) {
      expect(botLinkUpdateHostId(server, false)).toBeUndefined()
      expect(botLinkUpdateHostId(server, true)).toBe('paired-1')
    }
    const pairedComputer = computer('local')
    expect(botLinkUpdateHostId(pairedComputer, false)).toBe('paired-1')
    expect(botLinkUpdateHostId(pairedComputer, true)).toBe('paired-1')
  })
})

describe('botLinkUpdatePress', () => {
  it('navigates for its own link after that link clears, but not once a newer link is published', () => {
    const navigated: string[] = []
    publishBotLink(TARGET)
    const press = botLinkUpdatePress('paired 1', (href) => navigated.push(href))
    clearBotLink(readPendingBotLink()!.id)
    press()
    publishBotLink(TARGET)
    press()
    expect(navigated).toEqual(['/h/paired%201/edit?update=orca'])
  })
})
