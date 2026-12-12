import { afterEach, expect, it, vi } from 'vitest'
import type * as PooledRuns from '../../../provider-relay/provider-relay-pooled-runs'
import type { KeptProviderRelay } from '../../../provider-relay/app-provider-relays'
import { CodexKeptServers } from './codex-shared-server-kept-servers'
import { codexSharedServerSpec } from './codex-shared-server-key'
import { codexSharedRelayChatKey } from './codex-shared-server-relay'
import { launch } from './codex-shared-server-pool-fixture'
import {
  fakeProviderRelayChannel,
  EMPTY_RELAY_ATTACH
} from '../../../provider-relay/fake-provider-relay-channel.test-fixture'
import { relay } from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { resetScriptedRelays } from './codex-shared-server-relayed.test-fixture'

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

const run = {
  relayId: 'relay-identity',
  workload: 'lease',
  daemon: { instance: 'daemon', pid: 1, startedAtMs: 1 }
}
const access = { accountId: 'saved-alpha', enforceAccountAccess: true }
const keptServers = () =>
  new CodexKeptServers({
    track: (server) => server,
    freed: () => {},
    sweep: () => async () => true
  })

it('reattaches unknown-version launches only with the same verified credentials and configuration', async () => {
  const input = { ...launch(), env: { ...launch().env, SYNTHETIC_PROVIDER_KEY: 'synthetic-one' } }
  const original = await codexSharedServerSpec(input, [], null, access)
  const reopened = await codexSharedServerSpec(input, [], null, access)
  expect(reopened.key).not.toBe(original.key)
  const chatKey = codexSharedRelayChatKey(original.key, original.retainedLaunchKey)
  expect(chatKey).not.toContain('synthetic-one')
  expect(chatKey).not.toContain('saved-alpha')
  fixture.kept = {
    channel: fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH }).channel,
    info: { ...relay(run.relayId), chatKey }
  }
  const kept = keptServers()
  const attached = await kept.serverFor('chat', run, reopened)
  expect(attached?.spec.key).toBe(original.key)
  expect(
    await kept.serverFor('chat', run, await codexSharedServerSpec(input, [], null, access))
  ).toBe(attached)
  const known = await codexSharedServerSpec(input, [], '0.167.0', access)
  expect(known.key).not.toBe(original.key)
  expect(await kept.serverFor('chat', run, known)).toBe(attached)
  fixture.kept.info.chatKey = codexSharedRelayChatKey(known.key, known.retainedLaunchKey)
  expect((await keptServers().serverFor('chat', run, reopened))?.spec.key).toBe(known.key)
  for (const changed of [
    await codexSharedServerSpec(input, [], null, { ...access, accountId: 'saved-beta' }),
    await codexSharedServerSpec(
      { ...input, env: { ...input.env, SYNTHETIC_PROVIDER_KEY: 'synthetic-two' } },
      [],
      null,
      access
    ),
    await codexSharedServerSpec(
      { ...input, env: { ...input.env, CODEX_HOME: '/synthetic/other-home' } },
      [],
      null,
      access
    ),
    await codexSharedServerSpec(
      { ...input, args: ['-c', 'model_provider=custom', 'app-server'] },
      [],
      null,
      access
    )
  ]) {
    await expect(kept.serverFor('chat', run, changed)).rejects.toMatchObject({
      reason: 'projectAgentAccessDenied'
    })
  }
})

it('does not certify a retained server with unknown provenance after an unrestricted reattachment', async () => {
  const spec = await codexSharedServerSpec(launch(), [], null, access)
  fixture.kept = {
    channel: fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH }).channel,
    info: { ...relay(run.relayId), chatKey: 'codex-pool:legacy-unknown:server' }
  }
  const kept = keptServers()
  await expect(kept.serverFor('chat', run, spec)).rejects.toMatchObject({
    reason: 'projectAgentAccessDenied'
  })
  const attached = await kept.serverFor('chat', run, { ...spec, enforceAccountAccess: false })
  expect(attached?.spec.retainedLaunchKey).toBeUndefined()
  await expect(kept.serverFor('chat', run, spec)).rejects.toMatchObject({
    reason: 'projectAgentAccessDenied'
  })
})
