import { expect, it, onTestFinished, vi } from 'vitest'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { jsonProperty } from '../../../shared/json-stream/json-value-property'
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
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import {
  captureProviderRelayObservation,
  retainProviderRelay,
  trackManagedProviderRelayOwnership
} from '../../provider-relay/provider-relay-ownership'
import { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'

// #56419: one live relay must not pin the ownership entries for every completed chat.
it.skipIf(process.platform === 'win32')(
  'settles natural completion ownership while another relay stays live',
  async () => {
    const fixture = await createRelayCensusDaemon()
    onTestFinished(fixture.remove)
    onTestFinished(trackManagedProviderRelayOwnership())
    const current = await fixture.start()
    const { client, launchNonce } = current
    const channel = providerRelayChannel(client)
    const tracked = (relayId: string) =>
      captureProviderRelayObservation(launchNonce, relayId) !== null
    const released = new Map<string, () => void>()
    const release = channel.release.bind(channel)
    const lists: { payload: unknown; reply: Promise<unknown> }[] = []
    const request = client.request.bind(client)
    let reobserve: string | undefined
    vi.spyOn(channel, 'release').mockImplementation((id) => {
      release(id)
      released.get(id)?.()
      released.delete(id)
    })
    vi.spyOn(client, 'request').mockImplementation((type, payload, timeout, signal) => {
      if (type !== 'relayList') {
        return request(type, payload, timeout, signal)
      }
      const reply = request(type, payload, timeout, signal).then((result) => {
        if (reobserve) {
          retainProviderRelay(launchNonce, reobserve)
        }
        return result
      })
      lists.push({ payload, reply })
      return reply
    })
    const attach = (relayId: string, durable?: () => Promise<boolean>) => {
      const { promise: unbound, resolve } = Promise.withResolvers<void>()
      released.set(relayId, resolve)
      const child = new RelayedProviderChild({
        channel,
        relayId,
        pid: process.pid,
        policy: () => ({ idleStopMs: null, markers: [] }),
        durable
      })
      child.stdout.resume()
      return { child, unbound }
    }
    const checkFallback = async (id: string, remainsTracked: boolean) => {
      expect(lists.map(({ payload }) => payload)).toEqual([{ relayIds: [id] }])
      await lists[0].reply
      await nextTurn()
      expect(tracked(id)).toBe(remainsTracked)
      lists.length = 0
    }
    try {
      const live = await current.spawn('still-live')
      retainProviderRelay(launchNonce, live.relayId)
      for (const count of [10, 100]) {
        const completed: string[] = []
        for (let offset = 0; offset < count; offset += 3) {
          const group = await Promise.all(
            Array.from({ length: Math.min(3, count - offset) }, async (_, index) => {
              const relay = await current.spawn(`completion-${count}-${offset + index}`)
              const { child, unbound } = attach(relay.relayId)
              await child.start(0)
              relay.write('{"finished":true}\n')
              relay.exit()
              relay.endOutput()
              await unbound
              return relay.relayId
            })
          )
          completed.push(...group)
        }
        await expect(
          client.request<ListSessionsResult>('listSessions', undefined)
        ).resolves.toMatchObject({
          liveRelays: 1
        })
        expect(completed.filter(tracked)).toHaveLength(0)
        expect(tracked(live.relayId)).toBe(true)
        expect(lists).toHaveLength(0)
      }

      for (const refreshObservation of [false, true]) {
        const silent = await current.spawn(`silent-${refreshObservation}`)
        silent.exit()
        silent.endOutput()
        // The next attach delivers this already-ended relay's exit, with nothing to ack.
        await expect(
          client.request<ListSessionsResult>('listSessions', undefined)
        ).resolves.toMatchObject({
          liveRelays: 2,
          runningRelays: 1
        })
        reobserve = refreshObservation ? silent.relayId : undefined
        const { child, unbound } = attach(silent.relayId)
        await expect(child.start(0)).resolves.toMatchObject({ exit: { code: 0 } })
        await unbound
        await checkFallback(silent.relayId, refreshObservation)
      }
      reobserve = undefined

      const paused = await current.spawn('paused-exit')
      const received = Promise.withResolvers<void>()
      onTestFinished(
        client.onEvent((event) => {
          if (
            jsonProperty(event, 'event') === 'relayExit' &&
            jsonProperty(event, 'sessionId') === paused.relayId
          ) {
            received.resolve()
          }
        })
      )
      let delivered = false
      const unbindPaused = channel.bind(paused.relayId, {
        paused: () => true,
        exit: () => {
          delivered = true
        },
        line() {},
        ackWanted() {},
        disconnected() {},
        hostStopped() {},
        unbound() {}
      })
      // Bypass channel attach so the completion can only be learned from the stream.
      await client.request('relayAttach', { relayId: paused.relayId, fromSeq: 0 })
      paused.exit()
      paused.endOutput()
      await received.promise
      unbindPaused()
      await checkFallback(paused.relayId, false)
      expect(delivered).toBe(false)

      const unread = await current.spawn('unread')
      const { child, unbound } = attach(unread.relayId, async () => false)
      await child.start(0)
      unread.write('{"unread":true}\n')
      unread.exit()
      unread.endOutput()
      await unbound
      await checkFallback(unread.relayId, true)
      await expect(
        client.request<ListSessionsResult>('listSessions', undefined)
      ).resolves.toMatchObject({
        liveRelays: 2
      })
    } finally {
      vi.restoreAllMocks()
    }
  }
)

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
      let legacyBudget: number | undefined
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
          if (type === 'relayList') {
            legacyBudget = timeout
          }
          return legacyRequest(type, payload, timeout, signal)
        }
      )
      const expectedCalls = ['current listSessions', 'legacy listSessions', 'legacy relayList']
      for (rows of [100, 1000]) {
        await expect(countLiveOrcadDaemonSessions()).resolves.toBe(rows + 1)
        expect(calls.splice(0).sort()).toEqual(expectedCalls)
        expect(legacyBudget).toBeGreaterThan(0)
        expect(legacyBudget).toBeLessThanOrEqual(5_000)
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
      await expect(listOrcadDaemonWork(current.adapter, 0)).resolves.toBeNull()
      expect(probes.size).toBe(0)
      for (let request = 0; request < 3; request++) {
        await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveRelays: 0 })
        expect(consumer.isConnected()).toBe(false)
        expect([...probes].filter((probe) => probe.isConnected())).toHaveLength(0)
      }

      const abort = new AbortController()
      const request = DaemonClient.prototype.request
      let heldBudget: number | undefined
      vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(async function (
        this: DaemonClient,
        type,
        payload,
        budget,
        signal
      ) {
        const reply = await request.call(this, type, payload, budget, signal)
        if (this.protocolVersion === PROTOCOL_VERSION + 1 && signal === abort.signal) {
          heldBudget = budget
          abort.abort()
        }
        return reply
      })
      await expect(
        listOrcadDaemonWork(current.adapter, undefined, abort.signal)
      ).resolves.toBeNull()
      expect(heldBudget).toBeGreaterThan(0)
      expect(heldBudget).toBeLessThanOrEqual(5_000)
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
