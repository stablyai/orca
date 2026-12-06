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

/** A daemon that already runs one agent for the chat until that agent is closed. */
function daemonRunningAgent(chatKey: string, attached: boolean) {
  let running = true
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
        // Once the chat is free the daemon would start it; `unavailable` stands in for that here.
        return { refused: running ? 'chat-running' : 'unavailable' }
      }
      if (type === 'relayClose') {
        running = false
        return { closed: true }
      }
      if (type !== 'relayList') {
        return {}
      }
      const leftover = {
        relayId: 'leftover-1',
        chatKey,
        agent: 'test-agent',
        pid: 42,
        spawnedAtMs: 1,
        attached,
        exit: null,
        nextSeq: 0,
        ackedSeq: 0,
        pendingCount: 0
      }
      return { relays: running ? [leftover] : [] }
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
  const requests = (type: string) => sent.filter((request) => request.type === type)
  return { start, requests }
}

it('ends an agent of the chat that no app took, so the next start goes through', async () => {
  const { start, requests } = daemonRunningAgent('exclusive-leftover-chat', false)

  // A null here would let the caller start the agent as this app's own child, beside the other.
  await expect(start()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(requests('relaySpawn')).toEqual([
    expect.objectContaining({
      payload: expect.objectContaining({ spec: expect.objectContaining({ exclusive: true }) })
    })
  ])
  await expect
    .poll(() => requests('relayClose'))
    .toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ relayId: 'leftover-1' }) })
    ])

  // Nothing here holds the chat back: the retry reaches the daemon, which no longer refuses it.
  await expect(start()).resolves.toBeNull()
  expect(requests('relaySpawn')).toHaveLength(2)
})

it('leaves an agent another app holds running, and keeps refusing beside it', async () => {
  const { start, requests } = daemonRunningAgent('exclusive-held-chat', true)

  await expect(start()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  await expect(start()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)

  expect(requests('relayList')).not.toEqual([])
  expect(requests('relayClose')).toEqual([])
})
