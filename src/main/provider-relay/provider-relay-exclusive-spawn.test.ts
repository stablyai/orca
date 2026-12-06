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

it('starts no agent here when its daemon already runs one for the chat', async () => {
  const chatKey = 'exclusive-spawn-chat'
  const spawns: unknown[] = []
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
  const fakeClient = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({ providerRelay: true, pid: 1, launchNonce: 'daemon-1' }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: unknown) => {
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        spawns.push(payload)
        return { refused: 'chat-running' }
      }
      return type === 'relayList' ? { relays: [] } : {}
    }
  }
  installProviderRelayRoute({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path calls only these members
    current: async () => fakeClient as unknown as DaemonClient,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })

  // A null here would let the caller start the agent as this app's own child, beside the other.
  await expect(
    launchRelayedProviderProcess(
      { command: 'agent', args: [], cwd: '/tmp' },
      { chatKey, markers: { agent: 'test-agent', markers: [] }, only: 'spawn', exclusive: true }
    )
  ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(spawns).toEqual([
    expect.objectContaining({ spec: expect.objectContaining({ exclusive: true }) })
  ])
})
