import { afterEach, expect, it, vi } from 'vitest'
import type * as PooledRuns from '../../../provider-relay/provider-relay-pooled-runs'
import type { KeptProviderRelay } from '../../../provider-relay/app-provider-relays'
import { CodexKeptServers } from './codex-shared-server-kept-servers'
import type { CodexSharedServer } from './codex-shared-server'
import { codexSharedServerSpec } from './codex-shared-server-key'
import { fakeCodex, launch } from './codex-shared-server-pool-fixture'
import { assertKeptCodexAccountAccess } from '../../structured/acquisition/codex-kept-account-access'
import {
  fakeProviderRelayChannel,
  EMPTY_RELAY_ATTACH
} from '../../../provider-relay/fake-provider-relay-channel.test-fixture'
import { relay } from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { resetScriptedRelays, scriptedRelays } from './codex-shared-server-relayed.test-fixture'

const fixture = vi.hoisted((): { kept: KeptProviderRelay | null } => ({ kept: null }))
vi.mock('../../../provider-relay/provider-relay-pooled-runs', async (original) => ({
  ...(await original<typeof PooledRuns>()),
  pooledRelayRunGate: async () => fixture.kept
}))
vi.mock('../codex-app-server-relay', async (original) =>
  (await import('./codex-shared-server-relayed.test-fixture')).withScriptedRelay(await original())
)

afterEach(() => {
  fixture.kept = null
  resetScriptedRelays()
})

it('isolates live Codex servers by verified account even when the same home is reused', async () => {
  const { pool } = fakeCodex()
  const open = (sessionId: string, accountId?: string | null) =>
    pool.open(
      launch(),
      {},
      {
        sessionId,
        skillRoots: [],
        accountAccess: {
          accountId: accountId ?? null,
          enforceAccountAccess: accountId !== undefined
        }
      }
    )
  const first = await open('first', 'alpha')
  const next = await open('next', 'beta')
  const another = await open('another', 'beta')
  const unrestricted = await open('unrestricted')
  const shared = await open('shared')
  try {
    expect(first.pid).not.toBe(next.pid)
    expect(next.pid).toBe(another.pid)
    expect(unrestricted.pid).not.toBe(next.pid)
    expect(unrestricted.pid).toBe(shared.pid)
    await expect(open('unknown', null)).rejects.toMatchObject({
      reason: 'projectAgentAccessDenied'
    })
  } finally {
    await Promise.all([first, next, another, unrestricted, shared].map((lease) => lease.close()))
  }
})

it('requires the original launch identity before attaching or reusing a restricted kept server', async () => {
  const channel = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
  const spec = await codexSharedServerSpec(launch(), [], 'codex-cli 0.167.0', {
    accountId: 'allowed',
    enforceAccountAccess: true
  })
  fixture.kept = {
    channel: channel.channel,
    info: { ...relay('relay-1'), chatKey: 'codex-pool:old-api-key:server' }
  }
  const servers: CodexSharedServer[] = []
  const kept = new CodexKeptServers({
    track: (server) => {
      servers.push(server)
      return server
    },
    freed: () => {},
    sweep: () => async () => true
  })
  const run = {
    relayId: 'relay-1',
    workload: 'lease',
    daemon: { instance: 'daemon', pid: 1, startedAtMs: 1 }
  }
  await expect(kept.serverFor('chat', run, spec)).rejects.toMatchObject({
    reason: 'projectAgentAccessDenied'
  })
  expect(scriptedRelays()).toHaveLength(0)
  fixture.kept.info.chatKey = `codex-pool:${spec.key}:server`
  const matching = await kept.serverFor('chat', run, spec)
  expect(matching?.spec.key).toBe(spec.key)
  await expect(
    kept.serverFor('chat', run, { ...spec, key: 'different-verified-launch' })
  ).rejects.toMatchObject({ reason: 'projectAgentAccessDenied' })
  expect(servers).toHaveLength(1)
})

it('uses the previous run proof for kept dedicated and pooled chats, and lets a proven-ended run start fresh', async () => {
  const restricted = {
    enforceAccountAccess: true,
    accessAccountId: 'allowed',
    retainedAccessAccountId: null
  }
  await expect(assertKeptCodexAccountAccess(restricted, async () => true)).rejects.toMatchObject({
    reason: 'projectAgentAccessDenied'
  })
  await expect(
    assertKeptCodexAccountAccess(
      { ...restricted, retainedAccessAccountId: 'other' },
      async () => true
    )
  ).rejects.toMatchObject({ reason: 'projectAgentAccessDenied' })
  await expect(
    assertKeptCodexAccountAccess(
      { ...restricted, retainedAccessAccountId: 'allowed' },
      async () => true
    )
  ).resolves.toBeUndefined()
  await expect(assertKeptCodexAccountAccess(restricted, async () => false)).resolves.toBeUndefined()
})
