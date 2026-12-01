// Data-loss invariant: an ended agent's output survives an idle host's cleanup until its daemon
// says all of it reached the spool and an integration this run registered says its chat can't
// show it. A start whose chats failed to load (none registered) keeps it for a repaired start.
import { expect, it, vi } from 'vitest'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'

const unreadEnded: ProviderRelayInfo = {
  relayId: 'relay-unread',
  chatKey: 'chat-1',
  agent: 'claude',
  pid: null,
  spawnedAtMs: 1,
  attached: false,
  exit: { code: 0, signal: null },
  nextSeq: 5,
  ackedSeq: 1,
  pendingCount: 3,
  outputEnded: true
}

async function host(
  registered: boolean,
  relay: ProviderRelayInfo = unreadEnded,
  reportsOutputEnded = true
) {
  vi.resetModules()
  const route = await import('../../provider-relay/provider-relay-route')
  const inventory = await import('../../provider-relay/provider-relay-launch-inventory')
  const finished = await import('./orcad-finished-relays')
  if (registered) {
    inventory.registerReattachableProviderRelayAgent('claude', { provider: 'claude' })
  }
  const closed: string[] = []
  const client = {
    onEvent: () => () => {},
    request: async (type: string, params?: { relayId: string }) => {
      if (type === 'relayList') {
        return reportsOutputEnded ? { relays: [relay], reportsOutputEnded } : { relays: [relay] }
      }
      closed.push(params!.relayId)
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the census reads only list and close.
  const daemon = client as unknown as DaemonClient
  route.installProviderRelayRoute({
    current: async () => daemon,
    all: async () => [daemon],
    appVersion: '0.0.0',
    idleStopMs: () => null
  })
  return { finished, closed }
}

it('keeps unread output of an agent no integration registered', async () => {
  const unregistered = await host(false)
  expect(await unregistered.finished.countOutstandingRelays()).toBe(1)
  await unregistered.finished.closeFinishedRelays()
  expect(unregistered.closed).toEqual([])

  // A registered integration that can't open an ended agent: its chat recovers as ended.
  const registered = await host(true)
  expect(await registered.finished.countOutstandingRelays()).toBe(0)
  await registered.finished.closeFinishedRelays()
  expect(registered.closed).toEqual(['relay-unread'])

  // Exited, but its last output may still be reaching the spool: never cut off.
  const { outputEnded: _, ...draining } = unreadEnded
  const stillDraining = await host(true, draining)
  expect(await stillDraining.finished.countOutstandingRelays()).toBe(1)
  await stillDraining.finished.closeFinishedRelays()
  expect(stillDraining.closed).toEqual([])
  // Draining is not a settled answer an idle check may reuse; an older daemon that never reports
  // output's end changes its records only by expiring them.
  expect(await stillDraining.finished.countSettledOutstandingRelays()).toEqual({
    count: 1,
    settled: false
  })
  const older = await host(true, draining, false)
  expect(await older.finished.countSettledOutstandingRelays()).toEqual({ count: 1, settled: true })
})
