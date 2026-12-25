import { expect, it } from 'vitest'
import { BotSessionStart } from '../../../../src/shared/rpc-contract/bots-params'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { FakeSession } from '../../transport/connection/mobile-endpoint-supervisor-test-fakes'
import {
  forgetOfferAgentChoices,
  readBotAgentChoices,
  readNewBotAgentChoices,
  readOfferAgentChoices
} from './new-bot-host-reads'

it('keeps a host-advertised Muse side chat through the mobile launch contract', async () => {
  const client = new FakeSession('connected')
  client.sendRequest.mockResolvedValue({
    id: 'bot-agents',
    ok: true,
    result: { agents: ['muse', 'a-new-provider-the-phone-does-not-know'] },
    _meta: { runtimeId: 'desktop' }
  })

  const choices = await readBotAgentChoices(client)
  expect(choices).toEqual(['muse'])
  expect(BotSessionStart.parse({ botId: 'local-bot', agent: choices[0] }).agent).toBe('muse')
})

it("reads the host's New bot default agent", async () => {
  const client = createFakeRpcClient()
  const read = readNewBotAgentChoices(client)
  client.requests[0]?.resolve({
    id: 'rpc-1',
    ok: true,
    result: { agents: ['claude', 'codex'], defaultAgent: 'codex' }
  })
  expect(await read).toEqual({
    agents: ['claude', 'codex'],
    defaultAgent: 'codex',
    unavailable: {}
  })
})

it("picks an older host's default by the New bot priority, not display order", async () => {
  const client = createFakeRpcClient()
  const read = readNewBotAgentChoices(client)
  client.requests[0]?.resolve({
    id: 'rpc-1',
    ok: true,
    result: { agents: ['antigravity', 'grok'] }
  })
  expect(await read).toEqual({
    agents: ['antigravity', 'grok'],
    defaultAgent: 'grok',
    unavailable: {}
  })
})

it.each([10, 100])(
  'keeps %i rapid offer-card retries on one replacement read and preserves a newer answer',
  async (retries) => {
    const client = createFakeRpcClient()
    const first = readOfferAgentChoices(client)
    expect(client.requests).toHaveLength(1)
    client.requests[0]?.resolve({
      id: 'rpc-1',
      ok: true,
      result: { agents: ['codex'], unavailable: { claude: 'check-failed' } }
    })
    const stale = await first
    expect(stale.unavailable).toEqual({ claude: 'check-failed' })

    // First tap drops the settled stale answer and starts one replacement read.
    forgetOfferAgentChoices(client, stale)
    const replacement = readOfferAgentChoices(client)
    expect(client.requests).toHaveLength(2)

    // Repeated taps while the replacement read is pending stay on that single request.
    const joined = [replacement]
    for (let i = 1; i < retries; i += 1) {
      forgetOfferAgentChoices(client, stale)
      joined.push(readOfferAgentChoices(client))
    }
    expect(client.requests).toHaveLength(2)

    client.requests[1]?.resolve({
      id: 'rpc-2',
      ok: true,
      result: { agents: ['claude', 'codex'], unavailable: {} }
    })
    const fresh = await replacement
    expect(fresh.agents).toEqual(['claude', 'codex'])
    expect(await Promise.all(joined)).toEqual(Array.from({ length: retries }, () => fresh))

    // Another card holding the stale answer retrying later must not discard the newer answer.
    forgetOfferAgentChoices(client, stale)
    expect(await readOfferAgentChoices(client)).toBe(fresh)
    expect(client.requests).toHaveLength(2)
  }
)
