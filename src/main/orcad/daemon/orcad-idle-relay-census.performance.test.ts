import { expect, it, onTestFinished, vi } from 'vitest'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import type { ListSessionsResult } from '../../daemon/protocol/daemon-rpc-contract'
import { DaemonPtyRouter } from '../../daemon/providers/routing/daemon-pty-router'
import {
  disconnectDaemon,
  replaceDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import {
  collectOrcadTerminalCensus,
  listOrcadDaemonWork
} from '../diagnostics/orcad-terminal-census'
import { createRelayCensusDaemon } from './orcad-relay-census.test-fixture'
import { countLiveOrcadDaemonSessions } from './orcad-daemon-retirement'
import { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { discoverNewerProtocolHolds } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import { newerDaemonRelayClients } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'

// #54702: an older generation needing a listing must not make the current generation send relay rows.
it.skipIf(process.platform === 'win32')(
  'keeps scalar census work constant from N to 10N retained relays',
  async () => {
    const currentFixture = await createRelayCensusDaemon()
    onTestFinished(currentFixture.remove)
    const legacyFixture = await createRelayCensusDaemon(PROTOCOL_VERSION - 1)
    onTestFinished(legacyFixture.remove)
    const current = await currentFixture.start()
    const legacy = await legacyFixture.start()
    try {
      current.advanceLifecycle(120_000)
      legacy.advanceLifecycle(120_000)
      await legacy.spawn('old-relay')
      replaceDaemonProvider(
        new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
      )
      const currentRequest = current.client.request.bind(current.client)
      const legacyRequest = legacy.client.request.bind(legacy.client)
      const calls: string[] = []
      let rows = 0
      vi.spyOn(current.client, 'request').mockImplementation(
        async (type, payload, timeout, signal) => {
          calls.push(`current ${type}`)
          if (type === 'listSessions') {
            return { sessions: [], liveRelays: rows, outstandingRelays: rows }
          }
          return currentRequest(type, payload, timeout, signal)
        }
      )
      vi.spyOn(legacy.client, 'request').mockImplementation(
        async (type, payload, timeout, signal) => {
          calls.push(`legacy ${type}`)
          if (type === 'listSessions') {
            const reply = await legacyRequest<ListSessionsResult>(type, payload, timeout, signal)
            return { ...reply, outstandingRelays: undefined }
          }
          return legacyRequest(type, payload, timeout, signal)
        }
      )
      const expectedCalls = ['current listSessions', 'legacy listSessions', 'legacy relayList']
      for (rows of [100, 1000]) {
        await expect(countLiveOrcadDaemonSessions()).resolves.toBe(rows + 1)
        expect(calls.splice(0).sort()).toEqual(expectedCalls)
        await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
          liveRelays: rows + 1,
          daemonProtocolVersions: [PROTOCOL_VERSION - 1, PROTOCOL_VERSION]
        })
        expect(calls.splice(0).sort()).toEqual(expectedCalls)
      }
    } finally {
      vi.restoreAllMocks()
      await disconnectDaemon()
    }
  }
)

// #54702: counting a held daemon must let it idle and must leave a chat's pair alone.
it.skipIf(process.platform === 'win32')(
  'releases successful and canceled held probes without disconnecting a consumer',
  async () => {
    const currentFixture = await createRelayCensusDaemon()
    onTestFinished(currentFixture.remove)
    const retainedFixture = await createRelayCensusDaemon(PROTOCOL_VERSION + 1)
    onTestFinished(retainedFixture.remove)
    const current = await currentFixture.start()
    const retained = await retainedFixture.start()
    const probes = new Set<DaemonClient>()
    let consumer: DaemonClient | undefined
    try {
      replaceDaemonProvider(current.adapter)
      await discoverNewerProtocolHolds(retainedFixture.dir)
      consumer = newerDaemonRelayClients()[0]
      const connect = DaemonClient.prototype.ensureConnectedWithin
      vi.spyOn(DaemonClient.prototype, 'ensureConnectedWithin').mockImplementation(function (
        this: DaemonClient,
        budget
      ) {
        if (this.protocolVersion === PROTOCOL_VERSION + 1) {
          probes.add(this)
        }
        return connect.call(this, budget)
      })
      for (let request = 0; request < 3; request++) {
        await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveRelays: 0 })
        expect(consumer.isConnected()).toBe(false)
        expect([...probes].filter((probe) => probe.isConnected())).toHaveLength(0)
      }

      const abort = new AbortController()
      const request = DaemonClient.prototype.request
      vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(async function (
        this: DaemonClient,
        type,
        payload,
        budget,
        signal
      ) {
        const reply = await request.call(this, type, payload, budget, signal)
        if (this.protocolVersion === PROTOCOL_VERSION + 1 && signal === abort.signal) {
          abort.abort()
        }
        return reply
      })
      await expect(
        listOrcadDaemonWork(current.adapter, undefined, abort.signal)
      ).resolves.toBeNull()
      expect([...probes].filter((probe) => probe.isConnected())).toHaveLength(0)

      await consumer.ensureConnected()
      const relay = await retained.spawn('shared-consumer')
      await consumer.request('relayAttach', { relayId: relay.relayId, fromSeq: 0 })
      retained.advanceLifecycle(120_000)
      await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveRelays: 1 })
      expect([...probes].filter((probe) => probe.isConnected())).toHaveLength(0)
      await expect(consumer.request('relayList', {})).resolves.toMatchObject({
        relays: [{ relayId: relay.relayId, attached: true }]
      })
      await consumer.request('relayClose', { relayId: relay.relayId })
      consumer.disconnect()
      retained.client.disconnect()
      // Idle after adoption is driven by socket disconnects, independent of the startup deadline.
      await retained.idled
    } finally {
      vi.restoreAllMocks()
      consumer?.disconnect()
      await discoverNewerProtocolHolds('/no-orca-relay-census-test-endpoint')
      newerDaemonRelayClients()
      await disconnectDaemon()
    }
  }
)
