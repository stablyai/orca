import { describe, expect, it, vi } from 'vitest'
import { PolicyInput } from '../../shared/cloud-bots/cloud-bots-policy-wire'
import { createCloudBotsC1Fake } from './cloud-bots-c1-fake.test-fixture'
import { createCloudBotsClient, parseCloudBotsFeatures } from './cloud-bots-client'
import {
  createBotsTokenCache,
  type BotsIdentity,
  type BotsTokenMint
} from './cloud-bots-token-mint'
import {
  APPROVAL,
  DIFF,
  SHA_BASE,
  policyInput
} from '../../shared/cloud-bots/cloud-bots-wire-fixture-samples'

const NOW = 1_795_000_000_000
const ALEX: BotsIdentity = { userId: 'user_alex', orgId: 'org_acme' }

function setup(options: { mintTokens?: string[]; accepted?: string[] } = {}) {
  const fake = createCloudBotsC1Fake({ tokens: options.accepted ?? ['bots-token-1'] })
  let identity: BotsIdentity | null = ALEX
  const minted = [...(options.mintTokens ?? ['bots-token-1'])]
  const mint = vi.fn<BotsTokenMint>(async () => ({
    ok: true,
    value: { token: minted.shift() ?? 'spent', expiresAt: NOW + 300_000 }
  }))
  const client = createCloudBotsClient({
    baseUrl: 'https://connector.test',
    identity: () => identity,
    tokens: createBotsTokenCache({ identity: () => identity, mint, now: () => NOW }),
    fetchImpl: fake.fetch
  })
  return { fake, client, mint, switchTo: (next: BotsIdentity | null) => (identity = next) }
}

describe('cloud bots client', () => {
  it('creates a bot and reads it back by the id the server gave', async () => {
    const { client } = setup()
    const created = await client.call('createBot', {
      body: {
        v: 1,
        requestId: 'req_create_1',
        name: 'Docs bot',
        policy: PolicyInput.parse(policyInput)
      }
    })
    expect(created.ok).toBe(true)
    const botId = created.ok ? created.value.bot.botId : ''
    const read = await client.call('getBot', { botId })
    expect(read.ok && read.value.bot).toMatchObject({ botId, name: 'Docs bot', state: 'draft' })
  })

  it('surfaces the server code and words for a stale approval', async () => {
    const { client } = setup()
    const result = await client.call('decideApproval', {
      approvalId: APPROVAL,
      body: {
        v: 1,
        requestId: 'req_decide_1',
        decision: 'approve',
        expectedHeadSha: SHA_BASE,
        expectedDiffSha256: DIFF
      }
    })
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'approval_stale',
        status: 409,
        message: 'The diff changed since you opened it.'
      }
    })
  })

  it('refuses an id the wire would refuse without sending anything', async () => {
    const { client, fake, mint } = setup()
    const result = await client.call('getRun', { runId: '../cb_0123456789abcdef01234567' })
    expect(result).toEqual({ ok: false, error: { code: 'invalid_params', status: null } })
    const tree = await client.call('inspectTree', {
      runId: 'cbr_0123456789abcdef01234567',
      taskKey: 'fix-retry-test',
      sha: 'HEAD'
    })
    expect(tree.ok).toBe(false)
    expect(fake.calls).toEqual([])
    expect(mint).not.toHaveBeenCalled()
  })

  it('mints once more after a 401, and stops after a second', async () => {
    const renewed = setup({ mintTokens: ['bots-token-old', 'bots-token-1'] })
    const result = await renewed.client.call('listBots', {})
    expect(result.ok).toBe(true)
    expect(renewed.mint).toHaveBeenCalledTimes(2)

    const refused = setup({ mintTokens: ['bots-token-a', 'bots-token-b'], accepted: [] })
    expect(await refused.client.call('listBots', {})).toMatchObject({
      ok: false,
      error: { code: 'unauthenticated', status: 401 }
    })
    expect(refused.fake.calls).toEqual(['GET /v1/cloud-bots', 'GET /v1/cloud-bots'])
  })

  it('answers signed_out when the account switches mid-call', async () => {
    const { client, fake, switchTo } = setup()
    const slow = client.call('getRun', { runId: 'cbr_0123456789abcdef01234567' })
    switchTo({ userId: 'user_sam', orgId: 'org_acme' })
    expect(await slow).toEqual({ ok: false, error: { code: 'signed_out', status: 401 } })
    expect(fake.calls).toEqual(['GET /v1/cloud-bots/runs/cbr_0123456789abcdef01234567'])
  })

  it('reads a connector that lacks the route as not found, not offline', async () => {
    const client = createCloudBotsClient({
      baseUrl: 'https://connector.test',
      identity: () => ALEX,
      tokens: createBotsTokenCache({
        identity: () => ALEX,
        mint: async () => ({ ok: true, value: { token: 't', expiresAt: NOW + 300_000 } }),
        now: () => NOW
      }),
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    })
    expect(await client.call('needsYou', {})).toEqual({
      ok: false,
      error: { code: 'not_found', status: 404 }
    })
  })
})

describe('parseCloudBotsFeatures', () => {
  it('reads the comma list, dropping anything that isn’t a short feature name', () => {
    expect(parseCloudBotsFeatures(null)).toBeNull()
    expect(parseCloudBotsFeatures('registry, grants,secret-grants,<b>x</b>,')).toEqual([
      'registry',
      'grants',
      'secret-grants'
    ])
  })
})
