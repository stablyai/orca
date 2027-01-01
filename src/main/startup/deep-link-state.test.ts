import { describe, expect, it } from 'vitest'
import { DeepLinkState } from './deep-link-state'

describe('DeepLinkState bot-invite handling', () => {
  it('preserves pending bot-invite across discardConnectorLinks', () => {
    const links = new DeepLinkState()
    const inviteUrl = 'orca://?invite=Sam%2BTag%40Example.COM'
    expect(links.accepts(inviteUrl)).toBe(true)
    expect(links.capture([inviteUrl, 'orca://teams/connect?p=abc_-9'])).toBe(true)
    expect(links.consumeConnectorLink()).toBeNull()
    links.discardConnectorLinks()
    expect(links.consumeAccountLink()).toBeNull()
    expect(links.consumeBotInvite()).toEqual({ email: 'sam+tag@example.com' })
    expect(links.consumeBotInvite()).toBeNull()
  })

  it('round-trips bot-invite through drainArguments', () => {
    const links = new DeepLinkState()
    links.capture(['orca://?invite=Sam%2BTag%40Example.COM'])
    expect(links.drainArguments()).toEqual(['orca://?invite=sam%2Btag%40example.com'])
    expect(links.consumeBotInvite()).toBeNull()
  })
})
