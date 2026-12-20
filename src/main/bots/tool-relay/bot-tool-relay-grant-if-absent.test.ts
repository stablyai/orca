import { describe, expect, it } from 'vitest'
import { RelayGrants } from './bot-tool-relay-grants'
import { KeptRelayGrants } from './bot-tool-relay-kept-grants'

describe('RelayGrants.grantIfAbsent', () => {
  it('mints a bot-only grant when the bot has no token yet', () => {
    const grants = new RelayGrants()
    const token = grants.grantIfAbsent('bot-1', { bot: '/tmp/bot-1' })
    expect(grants.of(token)).toEqual({ owner: 'bot-1', folders: { bot: '/tmp/bot-1' } })
  })

  it('reuses an existing host-enabled grant without stripping host reach', () => {
    const grants = new RelayGrants()
    const original = grants.grant('bot-1', { bot: '/tmp/bot-1', host: '/tmp/host-mcp' })
    const reused = grants.grantIfAbsent('bot-1', { bot: '/tmp/bot-1' })
    expect(reused).toBe(original)
    expect(grants.of(reused)).toEqual({
      owner: 'bot-1',
      folders: { bot: '/tmp/bot-1', host: '/tmp/host-mcp' }
    })
  })

  it('exposes the same atomic commit check on KeptRelayGrants', async () => {
    const kept = new KeptRelayGrants(async () => null)
    try {
      const { token: original } = await kept.grant(
        'bot-2',
        { bot: '/tmp/bot-2', host: '/tmp/host-mcp' },
        async () => 'http://127.0.0.1:1',
        undefined
      )
      const reused = kept.grantIfAbsent('bot-2', { bot: '/tmp/bot-2' })
      expect(reused).toBe(original)
      expect(kept.of(reused)?.folders.host).toBe('/tmp/host-mcp')
    } finally {
      kept.close()
    }
  })
})
