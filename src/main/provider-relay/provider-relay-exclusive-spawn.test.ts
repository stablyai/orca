import { afterEach, expect, it } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  installProviderRelayRoute,
  KeptProviderRelayUnreachableError,
  launchRelayedProviderProcess
} from './app-provider-relays'

afterEach(() => {
  installProviderRelayRoute(null)
})

it('starts no agent here, and ends none, when its daemon already runs one for the chat', async () => {
  const chatKey = 'exclusive-spawn-chat'
  const sent: { type: string; payload: unknown }[] = []
  const client = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({ providerRelay: true, pid: 1, launchNonce: 'daemon-1' }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: unknown) => {
      sent.push({ type, payload })
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        return { refused: 'chat-running' }
      }
      return type === 'relayList' ? { relays: [] } : {}
    }
  }
  // The spawn request names the owner binary by this app's own path.
  setAppEnvironment({
    getPath: () => '/tmp',
    getAppPath: () => process.cwd(),
    getVersion: () => '1.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  installProviderRelayRoute({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path calls only these members
    current: async () => client as unknown as DaemonClient,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })
  const start = () =>
    launchRelayedProviderProcess(
      { command: 'agent', args: [], cwd: '/tmp' },
      { chatKey, markers: { agent: 'test-agent', markers: [] }, only: 'spawn', exclusive: true }
    )

  // A null here would let the caller start the agent as this app's own child, beside the other.
  await expect(start()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  // Each retry asks the daemon again, so the chat starts as soon as its agent has ended.
  await expect(start()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)

  const spawns = sent.filter((request) => request.type === 'relaySpawn')
  expect(spawns).toHaveLength(2)
  expect(spawns[0].payload).toEqual(
    expect.objectContaining({ spec: expect.objectContaining({ exclusive: true }) })
  )
  expect(sent.filter((request) => request.type === 'relayClose')).toEqual([])
})
