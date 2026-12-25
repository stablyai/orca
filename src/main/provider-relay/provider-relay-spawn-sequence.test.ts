import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  KeptProviderRelayUnreachableError,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  launchRelayedProviderProcess,
  registerReattachableProviderRelayAgent
} from './app-provider-relays'
import {
  forgetListedProviderRelayChat,
  forgetProviderRelayRunVerdict
} from './provider-relay-launch-inventory'
import { providerRelayChannel } from './provider-relay-channel'
import {
  dropUnattachedProviderRelaySpawn,
  endUnattachedProviderRelaySpawn
} from './provider-relay-unattached-spawns'
import {
  createTestHost,
  endedSettlementHosts,
  endedSettlementTempDirs,
  INSTANCE,
  spawnTestRelay,
  turns
} from './provider-relay-ended-settlement-fixtures'

vi.mock('./provider-relay-exit-probes', () => ({
  provenGone: () => Promise.resolve(false),
  agentProvenGone: () => Promise.resolve(false),
  cancelProviderRelayExitProbes: () => {}
}))

const chatKeys: string[] = []
afterEach(async () => {
  installProviderRelayRunGate(null)
  installProviderRelayRoute(null)
  for (const key of chatKeys.splice(0)) {
    dropUnattachedProviderRelaySpawn(key)
    forgetListedProviderRelayChat(key)
    forgetProviderRelayRunVerdict(key)
  }
  await Promise.all(endedSettlementHosts.splice(0).map((host) => host.dispose()))
  await Promise.all(
    endedSettlementTempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

describe('queued spawn-only send admission vs unattached spawns', () => {
  it('refuses a queued spawn-only send when an unproven unattached spawn lands before admission', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-queued-unattached-refuse-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, client, calls } = await createTestHost({
      prefix: 'orca-relay-queued-unattached-refuse-',
      closeResults: [
        { root: 'live', tree: 'live' },
        { root: 'live', tree: 'live' }
      ]
    })
    const gate = Promise.withResolvers<void>()
    installProviderRelayRoute({
      appVersion: '1.4.288',
      idleStopMs: () => null,
      current: async () => client,
      all: async () => [client],
      admitSpawn: async () => {
        await gate.promise
        return () => {}
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const send = launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
    )
    await turns()
    await expect(
      endUnattachedProviderRelaySpawn(
        { chatKey, markers: { agent: 'claude-code' } },
        providerRelayChannel(client),
        { relayId, pid: 42_535, daemonInstance: INSTANCE },
        client.getDaemonIdentity()
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    calls.length = 0
    gate.resolve()
    await expect(send).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(calls).not.toContain('relaySpawn')
  })

  it('clears a proven-gone unattached spawn inside admission before a queued spawn-only send spawns', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-queued-unattached-clear-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, client, calls } = await createTestHost({
      prefix: 'orca-relay-queued-unattached-clear-',
      closeResults: [
        { root: 'live', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ]
    })
    const gate = Promise.withResolvers<void>()
    installProviderRelayRoute({
      appVersion: '1.4.288',
      idleStopMs: () => null,
      current: async () => client,
      all: async () => [client],
      admitSpawn: async () => {
        await gate.promise
        return () => {}
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const send = launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
    )
    await turns()
    await expect(
      endUnattachedProviderRelaySpawn(
        { chatKey, markers: { agent: 'claude-code' } },
        providerRelayChannel(client),
        { relayId, pid: 42_535, daemonInstance: INSTANCE },
        client.getDaemonIdentity()
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    calls.length = 0
    gate.resolve()
    const fresh = await send
    expect(fresh).not.toBeNull()
    expect(calls.indexOf('relayClose')).toBeGreaterThanOrEqual(0)
    expect(calls.indexOf('relayClose')).toBeLessThan(calls.indexOf('relaySpawn'))
    expect(host.list([relayId]).relays).toHaveLength(0)
  })
})
