import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it } from 'vitest'
import type { ProviderRelayInfo } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { installProviderRelayRoute } from '../../../provider-relay/provider-relay-route'
import { settleStructuredAgentSessionWslStop } from './structured-agent-session-wsl-stop'

afterEach(() => installProviderRelayRoute(null))

it.each([100, 1_000])('settles %i relays with eight closes and four inventories', async (count) => {
  const rows = new Map<string, ProviderRelayInfo>()
  for (let index = 0; index < count; index += 1) {
    const relayId = `relay-${index}`
    rows.set(relayId, {
      relayId,
      agent: 'claude',
      chatKey: relayId,
      pid: index + 1,
      spawnedAtMs: 1,
      attached: false,
      exit: null,
      nextSeq: 1,
      ackedSeq: 0,
      pendingCount: 0
    })
  }
  let concurrent = 0
  let peak = 0
  let lists = 0
  const client = {
    getDaemonIdentity: () => ({ launchNonce: 'proof-start', providerRelay: true }),
    request: async (method: string, payload?: { relayId: string; daemonInstance: string }) => {
      if (method === 'relayList') {
        lists += 1
        return { daemonInstance: 'proof-start', relays: [...rows.values()] }
      }
      if (method !== 'relayCloseDrained' || payload?.daemonInstance !== 'proof-start') {
        throw new Error('Expected a close bound to the listed daemon start')
      }
      concurrent += 1
      peak = Math.max(peak, concurrent)
      await setImmediate()
      concurrent -= 1
      return { closed: rows.delete(payload.relayId) }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture replaces the daemon transport only.
  const daemon = client as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => daemon,
    all: async () => [daemon],
    appVersion: '0.0.0',
    idleStopMs: () => null
  })
  expect(await settleStructuredAgentSessionWslStop(undefined, () => true)).toBe(0)
  expect(rows.size).toBe(0)
  expect(peak).toBe(8)
  expect(lists).toBe(4)
})
