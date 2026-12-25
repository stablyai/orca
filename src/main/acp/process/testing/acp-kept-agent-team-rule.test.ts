import { afterEach, expect, it, vi } from 'vitest'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import { DSH_LAUNCH_SPEC } from '../../../dsh/dsh-acp-launch-spec'
import type { ProviderRelayLaunch } from '../../../provider-relay/provider-relay-launch'
import { launchRelayedAcpAgent } from '../acp-kept-agent'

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

it('persists pre-spawn CLI stamp in relay keep.note and restores it on reattach without corrupting account or tools parsing', async () => {
  let savedKeepNote: string | undefined
  let diskStamp = '0123456789abcdef'
  relays.launch.mockImplementationOnce(async (_launch: unknown, relay: ProviderRelayLaunch) => {
    savedKeepNote = relay.keep?.note
    // Simulate binary replacement happening during/after spawn.
    diskStamp = 'fedcba9876543210'
    return {
      reattached: false,
      managed: { close: vi.fn(async () => ({ root: 'exited' })) },
      child: { relayId: 'relay-1', exited: null, attachResult: null }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch fields read by launchRelayedAcpAgent.
  const launch = { spec: DSH_LAUNCH_SPEC, fullAccess: false, toolsKey: 'none' } as never
  const spawned = await launchRelayedAcpAgent(
    {
      deps: { spec: DSH_LAUNCH_SPEC },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the chat's id is read.
      acquire: { identity: { sessionId: 'chat-stamp' } } as never,
      abandoned: () => false,
      launchAccountKey: 'acct-a',
      readCliStamp: async () => diskStamp
    },
    launch,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handed to the mocked relay only.
    {} as never
  )
  expect(savedKeepNote).toBe('ask tools=none account="acct-a" cli=0123456789abcdef')
  expect(spawned?.cliStamp).toBe('0123456789abcdef')

  // Reattach after offline binary replacement: must restore old stamp, account key, and matching tools.
  const keptInitialize = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    result: { protocolVersion: 1, agentCapabilities: {} }
  })
  const keptStart = JSON.stringify({
    jsonrpc: '2.0',
    id: 2,
    result: { sessionId: 'sess-1' }
  })
  relays.launch.mockImplementationOnce(async () => ({
    reattached: true,
    managed: { close: vi.fn(async () => ({ root: 'exited' })) },
    child: {
      relayId: 'relay-1',
      exited: null,
      initializeLine: keptInitialize,
      attachResult: {
        launchNote: savedKeepNote,
        kept: [{ seq: 2, name: 'a:session/new' }],
        maxClientRequestId: 2
      },
      kept: {
        at: (seq: number) => (seq === 2 ? [keptStart] : [])
      }
    }
  }))
  const reattached = await launchRelayedAcpAgent(
    {
      deps: { spec: DSH_LAUNCH_SPEC },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the chat's id is read.
      acquire: { identity: { sessionId: 'chat-stamp' } } as never,
      abandoned: () => false,
      launchAccountKey: 'acct-a',
      readCliStamp: async () => diskStamp
    },
    launch,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handed to the mocked relay only.
    {} as never
  )
  expect(reattached?.cliStamp).toBe('0123456789abcdef')
  expect(reattached?.keptAccountKey).toBe('acct-a')
  expect(reattached?.freshOwed).toBeUndefined()
})
