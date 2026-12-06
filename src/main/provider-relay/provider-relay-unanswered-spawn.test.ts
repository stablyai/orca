import { afterEach, expect, it } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  DaemonConnectionLostError,
  DaemonRequestTimeoutError
} from '../daemon/protocol/daemon-errors'
import {
  installProviderRelayRoute,
  KeptProviderRelayUnreachableError,
  launchRelayedProviderProcess
} from './app-provider-relays'
// The Windows refusal path (daemonMayRelayIn) resolves app paths; tests stay Electron-free.
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'

setAppEnvironment({
  getPath: () => '.',
  getAppPath: () => process.cwd(),
  getVersion: () => '0.0.0-test',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})

afterEach(() => {
  installProviderRelayRoute(null)
})

it('refuses reattach-only launches after an unanswered spawn', async () => {
  const chatKey = 'unanswered-spawn-reattach-chat'
  const launch = { command: 'agent', args: [], cwd: '/tmp' }
  const markers = { agent: 'test-agent', markers: [] }
  const closed: unknown[] = []
  let listOrphan = false
  let currentCalls = 0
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
        throw new DaemonRequestTimeoutError('relaySpawn timed out')
      }
      if (type === 'relayList') {
        if (!listOrphan) {
          throw new DaemonConnectionLostError('Connection closed')
        }
        return {
          relays: [
            {
              relayId: 'orphan-1',
              chatKey,
              agent: markers.agent,
              pid: 42,
              spawnedAtMs: 1,
              attached: false,
              exit: null,
              nextSeq: 0,
              ackedSeq: 0,
              pendingCount: 0
            }
          ]
        }
      }
      if (type === 'relayClose') {
        closed.push(payload)
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path calls only these members
  let currentClient: DaemonClient | null = fakeClient as unknown as DaemonClient

  installProviderRelayRoute({
    current: async () => {
      currentCalls += 1
      return currentClient
    },
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })

  const run = (only?: 'reattach') =>
    launchRelayedProviderProcess(launch, { chatKey, markers, ...(only ? { only } : {}) })

  // Normal reattach-only probe with no unanswered spawn is an O(1) no-op with zero daemon lookups.
  await expect(run('reattach')).resolves.toBeNull()
  expect(currentCalls).toBe(0)

  // Unanswered spawn enters the unresolved window and refuses the launch.
  await expect(run()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)

  // While unresolved, an unrelated chat's reattach-only probe still returns null with no lookup.
  const callsBeforeOther = currentCalls
  await expect(
    launchRelayedProviderProcess(launch, { chatKey: 'other-chat', markers, only: 'reattach' })
  ).resolves.toBeNull()
  expect(currentCalls).toBe(callsBeforeOther)

  // While unresolved, reattach-only must refuse (never return null) even with no daemon client.
  const liveClient = currentClient
  currentClient = null
  await expect(run('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)

  // Once the daemon reconnects, reattach-only closes any unattached orphan and still refuses.
  currentClient = liveClient
  listOrphan = true
  await expect(run('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  await new Promise((resolve) => setImmediate(resolve))
  expect(closed).toEqual([{ relayId: 'orphan-1' }])
})
