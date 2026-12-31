import { afterEach, expect, it, vi } from 'vitest'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import { DROID_LAUNCH_SPEC } from '../../../droid/droid-acp-launch-spec'
import { DSH_LAUNCH_SPEC } from '../../../dsh/dsh-acp-launch-spec'
import { providerRelayAgentReattachable } from '../../../provider-relay/provider-relay-agent-capabilities'
import type { ProviderRelayLaunch } from '../../../provider-relay/provider-relay-launch'
import { launchRelayedAcpAgent } from '../acp-kept-agent'
import { registerAcpRelayAgent } from '../acp-relay-work-markers'

const relays = vi.hoisted(() => ({ launch: vi.fn() }))
vi.mock(import('../../../provider-relay/app-provider-relays'), async (original) => ({
  ...(await original()),
  launchRelayedProviderProcess: relays.launch
}))

afterEach(() => setAgentFullAccessPolicy(() => false))

it('refuses a full access start when the team rule arrives while the relay prepares', async () => {
  const spawned = vi.fn()
  relays.launch.mockImplementation(async (_launch: unknown, relay: ProviderRelayLaunch) => {
    setAgentFullAccessPolicy(() => true)
    relay.assertBeforeSpawn?.()
    spawned()
    return null
  })
  const release = vi.fn(async () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start is refused before it reads anything else.
  const launch = { spec: DSH_LAUNCH_SPEC, fullAccess: true, toolsKey: 't', release } as never
  await expect(
    launchRelayedAcpAgent(
      {
        deps: { spec: DSH_LAUNCH_SPEC },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the chat's id is read.
        acquire: { identity: { sessionId: 'chat-1' } } as never,
        abandoned: () => false
      },
      launch,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handed to the mocked relay only.
      {} as never
    )
  ).rejects.toThrow('turned off Full access')
  expect(spawned).not.toHaveBeenCalled()
  expect(release).toHaveBeenCalled()
})

it('reattaches a Droid an earlier build kept running, without starting a relayed one', async () => {
  registerAcpRelayAgent(DROID_LAUNCH_SPEC)
  registerAcpRelayAgent(ANTIGRAVITY_LAUNCH_SPEC)
  expect(providerRelayAgentReattachable('acp:droid')).toBe(true)
  expect(providerRelayAgentReattachable('acp:antigravity')).toBe(false)

  const asked: ProviderRelayLaunch['only'][] = []
  relays.launch.mockImplementation(async (_launch: unknown, relay: ProviderRelayLaunch) => {
    asked.push(relay.only)
    return null
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no relay comes back, so nothing else is read.
  const launch = { spec: DROID_LAUNCH_SPEC, fullAccess: false, toolsKey: 't' } as never
  const relayed = await launchRelayedAcpAgent(
    {
      deps: { spec: DROID_LAUNCH_SPEC },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the chat's id is read.
      acquire: { identity: { sessionId: 'chat-2' } } as never,
      abandoned: () => false
    },
    launch,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handed to the mocked relay only.
    {} as never
  )
  expect(relayed).toBeNull()
  expect(asked).toEqual(['reattach'])
})
