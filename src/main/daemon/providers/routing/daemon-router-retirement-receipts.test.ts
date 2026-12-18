import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rename } from 'node:fs/promises'
import { connectedRelayClient } from '../../../provider-relay/provider-relay-connected-client'
import { createConnection } from 'node:net'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { ProviderRelay } from '../../provider-relay/provider-relay'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { ProviderRelayListResult } from '../../protocol/daemon-provider-relay-protocol'
import type { ListSessionsResult, ShutdownIfIdleResult } from '../../protocol/daemon-rpc-contract'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import {
  disconnectDaemon,
  isDaemonTerminalAdmissionClosed,
  replaceDaemonProvider,
  requestIdleDaemonRetirement
} from '../lifecycle/daemon-provider-state'
import { DaemonPtyRouter } from './daemon-pty-router'
import { DrainedLegacyRetirementMonitor } from './daemon-legacy-idle-retirement'
import { createRelayCensusDaemon } from '../../../orcad/daemon/orcad-relay-census.test-fixture'
import { retireOrcadDaemonIfIdle } from '../../../orcad/daemon/orcad-daemon-retirement'
import {
  countOrcadTerminals,
  describeOrcadLiveWork,
  OrcadTerminalCensusSchema
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'

const cleanups: (() => Promise<void>)[] = []
async function daemon(...options: Parameters<typeof createRelayCensusDaemon>) {
  const fixture = await createRelayCensusDaemon(...options)
  cleanups.unshift(fixture.remove)
  return {
    dir: fixture.dir,
    start: async () => {
      const running = await fixture.start()
      cleanups.unshift(running.stop)
      return running
    }
  }
}

afterEach(async () => {
  const teardown = [() => vi.restoreAllMocks(), disconnectDaemon, ...cleanups.splice(0)]
  const failures: unknown[] = []
  for (const cleanup of teardown) {
    try {
      await cleanup()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Daemon retirement receipt teardown failed')
  }
})

describe.skipIf(process.platform === 'win32')('daemon retirement receipts and relay counts', () => {
  it.each(['Orca quit', 'orcad host stop'] as const)(
    'retires a Windows-retained legacy generation on %s',
    async (stop) => {
      const current = await (await daemon()).start()
      const legacy = await (await daemon(PROTOCOL_VERSION - 1)).start()
      const router = new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
      replaceDaemonProvider(router)
      const checks: Promise<void>[] = []
      const check = DrainedLegacyRetirementMonitor.prototype.check
      vi.spyOn(DrainedLegacyRetirementMonitor.prototype, 'check').mockImplementation(function (
        this: DrainedLegacyRetirementMonitor<unknown>,
        target: unknown
      ) {
        const completed = check.call(this, target)
        checks.push(completed)
        return completed
      })
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
      await router.discoverLegacySessions()
      // Await the real checks, including their inventory and retirement RPCs.
      await Promise.all(checks)
      expect(router.getLegacyAdapters()).toEqual([legacy.adapter])
      await (stop === 'Orca quit'
        ? router.disconnectOnly()
        : expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'retired' }))
      await expect(legacy.idled).resolves.toBeUndefined()
      await expect(current.idled).resolves.toBeUndefined()
      platform.mockRestore()
    }
  )

  it('closes a fixture that fails after its adapter authenticates', async () => {
    const current = await (await daemon()).start()
    const sibling = await daemon(PROTOCOL_VERSION - 1)
    const connect = DaemonPtyAdapter.prototype.establishLifecycleLease
    const partiallyConnected: DaemonClient[] = []
    vi.spyOn(DaemonPtyAdapter.prototype, 'establishLifecycleLease').mockImplementationOnce(
      async function (this: DaemonPtyAdapter) {
        await connect.call(this)
        const client = this.getProviderRelayClient()
        if (client) {
          partiallyConnected.push(client)
        }
        throw new Error('fixture failed after hello')
      }
    )
    await expect(sibling.start()).rejects.toThrow('fixture failed after hello')
    expect(partiallyConnected.map((client) => client.isConnected())).toEqual([false])
    const connectAgain = new Promise<void>((resolve, reject) => {
      const socket = createConnection(getDaemonSocketPath(sibling.dir, PROTOCOL_VERSION - 1))
      socket.once('error', reject)
      socket.once('connect', () => {
        socket.destroy()
        resolve()
      })
    })
    await expect(connectAgain).rejects.toMatchObject({
      code: expect.stringMatching(/^(ENOENT|ECONNREFUSED)$/)
    })
    await expect(current.client.request('listSessions', undefined)).resolves.toMatchObject({
      sessions: []
    })
  })

  it('keeps existing no-argument retirement working and rejects relays admitted before shutdownIfIdle', async () => {
    const idleDaemon = await (await daemon()).start()
    replaceDaemonProvider(idleDaemon.adapter)
    await expect(requestIdleDaemonRetirement()).resolves.toEqual({ state: 'retiring' })
    expect(idleDaemon.adapter.hasRetiredForIdle()).toBe(true)

    const busyDaemon = await (await daemon()).start()
    replaceDaemonProvider(busyDaemon.adapter)
    const realRequest = busyDaemon.client.request.bind(busyDaemon.client)
    let admitted: string | undefined
    vi.spyOn(busyDaemon.client, 'request').mockImplementation(
      async (type, payload, timeout, signal) => {
        if (type === 'shutdownIfIdle') {
          admitted = (await busyDaemon.spawn('admitted-after-census')).relayId
        }
        return realRequest(type, payload, timeout, signal)
      }
    )
    await expect(requestIdleDaemonRetirement()).resolves.toMatchObject({
      state: 'busy',
      liveSessions: 1
    })
    expect(admitted).toBeDefined()
    await expect(busyDaemon.client.request('relayList', {})).resolves.toMatchObject({
      relays: [{ relayId: admitted, exit: null }]
    })
  })

  const retirementScenarios = [
    'same start',
    'successor',
    'unscoped successor',
    'revoked authority',
    'busy sibling',
    'busy sibling with relay reconnect'
  ]

  it.each(retirementScenarios)(
    'scopes a pending router retirement receipt to its original authority (%s)',
    async (owner) => {
      const fixture = await daemon()
      const current = await fixture.start()
      const legacy = await (await daemon(PROTOCOL_VERSION - 1)).start()
      const router = new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
      replaceDaemonProvider(router)
      const expected = new Map<DaemonPtyAdapter, string>([
        [current.adapter, current.launchNonce],
        [legacy.adapter, legacy.launchNonce]
      ])
      const currentState = Promise.withResolvers<string>()
      const waiting = Promise.withResolvers<void>()
      const finish = Promise.withResolvers<void>()
      const retire = current.adapter.requestIdleRetirement.bind(current.adapter)
      vi.spyOn(current.adapter, 'requestIdleRetirement').mockImplementation(async (...args) => {
        const result = await retire(...args)
        currentState.resolve(result.state)
        return result
      })
      const request = legacy.client.request.bind(legacy.client)
      vi.spyOn(legacy.client, 'request').mockImplementation(
        async (type, payload, timeout, signal) => {
          if (type === 'shutdownIfIdle') {
            waiting.resolve()
            await finish.promise
          }
          return request(type, payload, timeout, signal)
        }
      )
      let authorized = true
      const authority = () => authorized
      const reconnectThroughRelay = owner === 'busy sibling with relay reconnect'
      const hasBusySibling = owner === 'busy sibling' || reconnectThroughRelay
      const scoped = owner !== 'unscoped successor'
      const replacesCurrent = owner === 'successor' || !scoped
      const requestRetirement = () =>
        scoped
          ? router.requestIdleRetirement(new Map(expected), authority)
          : router.requestIdleRetirement()
      const connectSuccessor = async () => {
        await current.idled
        current.client.disconnect()
        expect(current.adapter.isIdleRetirementAdmissionClosed()).toBe(true)
        const successor = await fixture.start()
        if (reconnectThroughRelay) {
          expect(await connectedRelayClient(current.client)).toBe(current.client)
        } else {
          await current.adapter.establishLifecycleLease()
        }
        expect(current.client.getDaemonIdentity()?.launchNonce).toBe(successor.launchNonce)
        expect(current.adapter.hasRetiredForIdle()).toBe(false)
        return successor
      }
      const first = requestRetirement()
      try {
        await Promise.race([
          Promise.all([
            currentState.promise.then((state) => expect(state).toBe('retiring')),
            waiting.promise
          ]),
          first.then(({ state }) => {
            throw new Error(`Router retirement settled early with state "${state}"`)
          })
        ])
        if (scoped) {
          await expect(router.requestIdleRetirement()).resolves.toEqual({ state: 'unverifiable' })
        }
        await expect(router.requestIdleRetirement(expected, () => true)).resolves.toEqual({
          state: 'unverifiable'
        })
        await expect(
          legacy.adapter.requestIdleRetirement(legacy.launchNonce, () => true)
        ).resolves.toEqual({ state: 'unverifiable' })
        router.releaseIdleRetirementFence()
        expect(router.retirement.admissionClosed).toBe(true)
        const matching = requestRetirement()
        if (replacesCurrent) {
          const successor = await connectSuccessor()
          expect(isDaemonTerminalAdmissionClosed()).toBe(true)
          await expect(successor.spawn('replacement-still-accepting')).resolves.toHaveProperty(
            'relayId'
          )
          const replacement = new Map(expected).set(current.adapter, successor.launchNonce)
          await expect(router.requestIdleRetirement(replacement, authority)).resolves.toEqual({
            state: 'unverifiable'
          })
        }
        if (owner === 'revoked authority') {
          authorized = false
          await expect(router.requestIdleRetirement(expected, authority)).resolves.toEqual({
            state: 'unverifiable'
          })
        }
        if (hasBusySibling) {
          await legacy.spawn('late-relay')
        }
        finish.resolve()
        const settlement = hasBusySibling
          ? { state: 'busy', liveSessions: 1 }
          : { state: replacesCurrent ? 'unverifiable' : 'retiring' }
        await expect(matching).resolves.toEqual(
          owner === 'revoked authority' ? { state: 'unverifiable' } : settlement
        )
        await expect(first).resolves.toEqual(settlement)
        expect(router.retirement.admissionClosed).toBe(settlement.state === 'retiring')
        if (hasBusySibling) {
          expect(current.adapter.hasRetiredForIdle()).toBe(true)
          expect(isDaemonTerminalAdmissionClosed()).toBe(true)
          await connectSuccessor()
        }
        if (replacesCurrent || hasBusySibling) {
          expect(isDaemonTerminalAdmissionClosed()).toBe(false)
        }
      } finally {
        finish.resolve()
        await first.catch(() => {})
      }
    }
  )

  it('keeps an accepted retirement receipt tied to the start that retired', async () => {
    const fixture = await daemon()
    const original = await fixture.start()
    replaceDaemonProvider(original.adapter)
    const realRequest = original.client.request.bind(original.client)
    let originalRetirement: ShutdownIfIdleResult | undefined
    let replacement: Awaited<ReturnType<typeof fixture.start>> | undefined
    vi.spyOn(original.client, 'request').mockImplementation(
      async (type, payload, timeout, signal) => {
        if (type !== 'shutdownIfIdle' || originalRetirement) {
          return realRequest(type, payload, timeout, signal)
        }
        const result = await realRequest<ShutdownIfIdleResult>(type, payload, timeout, signal)
        originalRetirement = result
        if (result.retiring) {
          await rename(original.client.socketPath, `${original.client.socketPath}.old`)
          original.client.disconnect()
          replacement = await fixture.start()
          await original.adapter.establishLifecycleLease()
        }
        return result
      }
    )
    await expect(requestIdleDaemonRetirement()).resolves.toEqual({ state: 'unverifiable' })
    expect(originalRetirement).toMatchObject({ retiring: true })
    expect(replacement).toBeDefined()
    expect(original.client.getDaemonIdentity()?.launchNonce).toBe(replacement?.launchNonce)
    expect(original.adapter.hasRetiredForIdle()).toBe(false)
    await expect(requestIdleDaemonRetirement()).resolves.toEqual({ state: 'unverifiable' })
    await expect(replacement?.spawn('replacement-still-accepting')).resolves.toHaveProperty(
      'relayId'
    )
  })

  it('serves optional relay counts, same-start finished-only close proof, and legacy relayClose reply shape', async () => {
    const running = await (await daemon()).start()
    const liveRelay = await running.spawn('live-relay')
    const unverifiedRelay = await running.spawn('unverified-tree', 'unverifiable')
    const finishedRelay = await running.spawn('finished-relay')

    // Deliver exit and end stdout for both finished relays.
    // Before a client receives the exit, both finished relays remain outstanding.
    unverifiedRelay.exit()
    unverifiedRelay.endOutput()
    finishedRelay.exit()
    finishedRelay.endOutput()
    await expect
      .poll(async () => {
        const listed = await running.client.request<ProviderRelayListResult>('relayList', {})
        return listed.relays.filter((entry) => entry.outputEnded === true).length
      })
      .toBe(2)

    await expect(
      running.client.request<ListSessionsResult>('listSessions', undefined)
    ).resolves.toMatchObject({
      sessions: [],
      liveRelays: 3,
      runningRelays: 1,
      outstandingRelays: 3
    })

    // Seed the uncommon retained row by deferring ordinary release until after attach and detach.
    const release = vi.spyOn(ProviderRelay.prototype, 'finished', 'get').mockReturnValue(false)
    for (const relay of [unverifiedRelay, finishedRelay]) {
      await running.client.request('relayAttach', { relayId: relay.relayId, fromSeq: 0 })
      await running.client.request('relayDetach', { relayId: relay.relayId })
    }
    release.mockRestore()

    await expect(
      running.client.request<ListSessionsResult>('listSessions', undefined)
    ).resolves.toMatchObject({
      sessions: [],
      liveRelays: 3,
      runningRelays: 1,
      outstandingRelays: 1
    })

    const listed = await running.client.request<ProviderRelayListResult>('relayList', {})
    expect(listed.closesFinishedRelays).toBe(true)
    expect(listed.daemonInstance).toBe(running.launchNonce)
    expect(listed.relays).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          relayId: finishedRelay.relayId,
          outputEnded: true,
          exitDelivered: true
        })
      ])
    )

    // Mismatched daemon start is rejected without touching the relay.
    await expect(
      running.client.request('relayClose', {
        relayId: finishedRelay.relayId,
        finishedOn: 'wrong-daemon-start'
      })
    ).resolves.toEqual({ closed: false })

    // Live (non-reclaimable) relay is rejected under finishedOn.
    await expect(
      running.client.request('relayClose', {
        relayId: liveRelay.relayId,
        finishedOn: running.launchNonce
      })
    ).resolves.toEqual({
      closed: false,
      relayId: liveRelay.relayId,
      daemonInstance: running.launchNonce
    })

    // Forced unverified tree is rejected under finishedOn and sets treeCloseUnproven.
    await expect(
      running.client.request('relayClose', {
        relayId: unverifiedRelay.relayId,
        finishedOn: running.launchNonce
      })
    ).resolves.toEqual({
      closed: false,
      relayId: unverifiedRelay.relayId,
      daemonInstance: running.launchNonce
    })
    await expect(
      running.client.request<ProviderRelayListResult>('relayList', {
        relayIds: [unverifiedRelay.relayId]
      })
    ).resolves.toMatchObject({
      relays: [{ relayId: unverifiedRelay.relayId, treeCloseUnproven: true }]
    })

    // Proven finished relay closes with same-start receipt.
    await expect(
      running.client.request('relayClose', {
        relayId: finishedRelay.relayId,
        finishedOn: running.launchNonce
      })
    ).resolves.toEqual({
      closed: true,
      relayId: finishedRelay.relayId,
      daemonInstance: running.launchNonce
    })

    // Legacy relayClose (no finishedOn) keeps its exact { closed } reply shape.
    const legacyReply = await running.client.request('relayClose', {
      relayId: liveRelay.relayId
    })
    expect(legacyReply).toStrictEqual({ closed: true })
  })

  it('computes compatible terminal counts and descriptions when liveRelays is absent or present', () => {
    const legacyCensus = OrcadTerminalCensusSchema.parse({
      liveSessions: 3,
      startedSinceActivation: 0,
      daemonProtocolVersion: PROTOCOL_VERSION
    })
    expect(countOrcadTerminals(legacyCensus)).toBe(3)
    expect(describeOrcadLiveWork(3)).toBe('3 live terminals')

    const relayCensus = OrcadTerminalCensusSchema.parse({
      liveSessions: 3,
      liveRelays: 2,
      startedSinceActivation: 0,
      daemonProtocolVersion: PROTOCOL_VERSION
    })
    expect(countOrcadTerminals(relayCensus)).toBe(1)
    expect(describeOrcadLiveWork(3, 2)).toBe('1 live terminal and 2 kept chats')
    expect(describeOrcadLiveWork(1, 1)).toBe('1 kept chat')

    const unknownCensus = OrcadTerminalCensusSchema.parse({
      liveSessions: null,
      liveRelays: null,
      startedSinceActivation: null,
      daemonProtocolVersion: null
    })
    expect(countOrcadTerminals(unknownCensus)).toBeNull()
  })
})
