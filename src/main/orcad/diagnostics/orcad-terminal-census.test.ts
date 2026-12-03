import '../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rename } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import { registerReattachableProviderRelayAgent } from '../../provider-relay/provider-relay-launch-inventory'
import { trackManagedProviderRelayOwnership } from '../../provider-relay/provider-relay-ownership'
import { installProviderRelayRoute } from '../../provider-relay/provider-relay-route'
import { providerRelayRunLiveness } from '../../provider-relay/provider-relay-run-liveness'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { collectOrcadTerminalCensus } from './orcad-terminal-census'
import { createRelayCensusDaemon } from '../daemon/orcad-relay-census.test-fixture'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { discoverNewerProtocolHolds } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import { newerDaemonRelayClients } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { DaemonPtyRouter } from '../../daemon/providers/routing/daemon-pty-router'
import { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import { getDaemonSocketPath } from '../../daemon/launch/daemon-spawner'
import type {
  ListSessionsResult,
  ShutdownIfIdleResult
} from '../../daemon/protocol/daemon-rpc-contract'
import {
  disconnectDaemon,
  replaceDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { planOrcadUpdate } from '../../managed-server/activation/orcad-update-plan'
import { emptyOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { rollbackRecountRefusal } from '../../managed-server/lifecycle/orcad-rollback-admission'
import { countOrcadTerminals } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { retireOrcadDaemonIfIdle } from '../daemon/orcad-daemon-retirement'
import type { ProviderRelayListResult } from '../../daemon/protocol/daemon-provider-relay-protocol'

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
  const teardown = [
    () => vi.restoreAllMocks(),
    () => installProviderRelayRoute(null),
    () => discoverNewerProtocolHolds('/no-orca-relay-census-test-endpoint'),
    () => newerDaemonRelayClients(),
    disconnectDaemon,
    ...cleanups.splice(0)
  ]
  const failures: unknown[] = []
  for (const cleanup of teardown) {
    try {
      await cleanup()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Kept-chat census teardown failed')
  }
})

describe.skipIf(process.platform === 'win32')('managed kept-chat census', () => {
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

  it('refuses a legacy split census when a new PTY replaces the only relay between reads', async () => {
    const current = await (await daemon()).start()
    const legacy = await (
      await daemon(PROTOCOL_VERSION - 1, () => {
        let onExit: ((code: number) => void) | undefined
        const exit = () => onExit?.(0)
        return {
          pid: 44_446,
          getForegroundProcess: () => null,
          write() {},
          resize() {},
          signal() {},
          onData() {},
          dispose() {},
          kill: exit,
          forceKill: exit,
          terminateOwnedTree: () => 'unavailable',
          onExit(callback) {
            onExit = callback
          }
        }
      })
    ).start()
    replaceDaemonProvider(
      new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
    )
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: 0,
      liveRelays: 0
    })

    const relay = await legacy.spawn('before-pty')
    const request = legacy.client.request.bind(legacy.client)
    let handoff = false
    vi.spyOn(legacy.client, 'request').mockImplementation(
      async (type, payload, timeout, signal) => {
        if (type === 'listSessions') {
          const reply = await request<ListSessionsResult>(type, payload, timeout, signal)
          return { ...reply, outstandingRelays: undefined }
        }
        if (type === 'relayList' && handoff) {
          await request('createOrAttach', { sessionId: 'handoff-pty', cols: 80, rows: 24 })
          await request('relayClose', { relayId: relay.relayId })
        }
        return request(type, payload, timeout, signal)
      }
    )
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: 1,
      liveRelays: 1
    })
    handoff = true
    const census = await collectOrcadTerminalCensus(0)
    expect(census).toMatchObject({ liveSessions: null, liveRelays: null })
    expect(rollbackRecountRefusal(census, false)).toMatchObject({ outcome: 'refused' })
    expect((await request<ListSessionsResult>('listSessions', undefined)).sessions).toMatchObject([
      { sessionId: 'handoff-pty', isAlive: true }
    ])
  })

  it.each(['same start', 'successor', 'revoked authority', 'busy sibling'])(
    'scopes a pending router retirement receipt to its original authority with a %s',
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
      const first = router.requestIdleRetirement(expected, authority)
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
        await expect(router.requestIdleRetirement()).resolves.toEqual({ state: 'unverifiable' })
        await expect(router.requestIdleRetirement(expected, () => true)).resolves.toEqual({
          state: 'unverifiable'
        })
        await expect(
          legacy.adapter.requestIdleRetirement(legacy.launchNonce, () => true)
        ).resolves.toEqual({ state: 'unverifiable' })
        router.releaseIdleRetirementFence()
        expect(router.retirement.admissionClosed).toBe(true)
        const matching = router.requestIdleRetirement(new Map(expected), authority)
        if (owner === 'successor') {
          await current.idled
          current.client.disconnect()
          const successor = await fixture.start()
          await current.adapter.establishLifecycleLease()
          expect(current.client.getDaemonIdentity()?.launchNonce).toBe(successor.launchNonce)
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
        if (owner === 'busy sibling') {
          await legacy.spawn('late-relay')
        }
        finish.resolve()
        const settlement =
          owner === 'busy sibling'
            ? { state: 'busy', liveSessions: 1 }
            : { state: owner === 'successor' ? 'unverifiable' : 'retiring' }
        await expect(matching).resolves.toEqual(
          owner === 'revoked authority' ? { state: 'unverifiable' } : settlement
        )
        await expect(first).resolves.toEqual(settlement)
        expect(router.retirement.admissionClosed).toBe(settlement.state === 'retiring')
      } finally {
        finish.resolve()
        await first.catch(() => {})
      }
    }
  )

  it('conserves a held newer relay across a primary restart and rejects a replacement with an identical count', async () => {
    const current = await daemon()
    const primary = await current.start()
    replaceDaemonProvider(primary.adapter)
    const retained = await daemon(PROTOCOL_VERSION + 1)
    const newer = await retained.start()
    const kept = await newer.spawn('kept-newer')
    await discoverNewerProtocolHolds(retained.dir)

    const census = await collectOrcadTerminalCensus(0)
    expect(census).toMatchObject({
      liveSessions: 1,
      liveRelays: 1,
      startedSinceActivation: 0,
      daemonProtocolVersions: [PROTOCOL_VERSION + 1]
    })
    expect(countOrcadTerminals(census)).toBe(0)
    expect(rollbackRecountRefusal(census, false)).toMatchObject({ outcome: 'refused' })
    const update = (protocolVersion: number) =>
      planOrcadUpdate({
        census,
        candidateDaemonProtocol: { protocolVersion, previousProtocolVersions: [] },
        record: { ...emptyOrcadActivationRecord(), active: 'old' },
        candidateVersion: 'new',
        force: true
      })
    expect(update(PROTOCOL_VERSION + 1)).toMatchObject({
      action: 'proceed',
      preservesLiveDaemon: true
    })
    expect(update(PROTOCOL_VERSION)).toMatchObject({ action: 'defer' })
    expect(await retireOrcadDaemonIfIdle()).toMatchObject({ retirement: 'live', liveSessions: 1 })

    await primary.stop()
    replaceDaemonProvider((await current.start()).adapter)
    expect(await collectOrcadTerminalCensus(0)).toEqual(census)
    const held = newerDaemonRelayClients()[0]
    await held.ensureConnected()
    await expect(held.request<ProviderRelayListResult>('relayList', {})).resolves.toMatchObject({
      relays: [{ relayId: kept.relayId }],
      daemonInstance: newer.launchNonce
    })

    await newer.stop()
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: null })
    const replacement = await retained.start()
    await replacement.spawn('different-relay-with-same-count')
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: null,
      liveRelays: null
    })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
  })

  it('holds the original start through reconnect to an empty successor and local sink release', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const fixture = await daemon()
    const original = await fixture.start()
    replaceDaemonProvider(original.adapter)
    const relay = await original.spawn('owned-by-original')
    const witness = new DaemonClient(original.client)
    await witness.ensureConnected()
    cleanups.unshift(async () => witness.disconnect())
    const unbind = providerRelayChannel(original.client).bind(relay.relayId, {
      line() {},
      exit() {},
      ackWanted() {},
      disconnected() {},
      unbound() {}
    })

    original.client.disconnect()
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveRelays: 1 })
    // The fixture owns both names. Moving the listener leaves the old authenticated pair alive.
    await rename(original.client.socketPath, `${original.client.socketPath}.old`)
    original.client.disconnect()
    const successor = await fixture.start()
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: null })
    successor.client.disconnect()
    expect(original.client.getDaemonIdentity()?.launchNonce).toBe(successor.launchNonce)
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })

    unbind()
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    await expect(witness.request('relayList', {})).resolves.toMatchObject({
      daemonInstance: original.launchNonce,
      relays: [{ relayId: relay.relayId, exit: null }]
    })
    await expect(providerRelayChannel(witness).close(relay.relayId)).resolves.toEqual({
      closed: true
    })
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: 0 })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'retired' })
  })

  it('rechecks an uncovered binding after the adapter awaits its final connection', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const current = await (await daemon()).start()
    replaceDaemonProvider(current.adapter)
    const older = await (await daemon()).start()
    const relay = await older.spawn('late-captured-owner')
    const connect = current.client.ensureConnected.bind(current.client)
    vi.spyOn(current.client, 'ensureConnected').mockImplementationOnce(async () => {
      await connect()
      providerRelayChannel(older.client).bind(relay.relayId, {
        line() {},
        exit() {},
        ackWanted() {},
        disconnected() {},
        unbound() {}
      })
    })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    await expect(current.spawn('still-accepting')).resolves.toHaveProperty('relayId')
  })

  it('retains an unreachable owner observed from a restored run until its relay closes', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const original = await (await daemon()).start()
    const relay = await original.spawn('restored-observer')
    const replacement = await (await daemon()).start()
    replaceDaemonProvider(replacement.adapter)
    registerReattachableProviderRelayAgent('restored-observer-test', { provider: 'codex' })
    installProviderRelayRoute({
      current: async () => replacement.client,
      all: async () => [replacement.client],
      appVersion: 'test',
      idleStopMs: () => null
    })
    const startedAtMs = await readProcessStartTimeMs(process.pid)
    if (startedAtMs === null) {
      throw new Error('Cannot prove that the original fixture host is live')
    }
    const record = {
      sessionId: 'restored-observer',
      provider: 'codex',
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
      lastRunPlacement: {
        fence: 1,
        kind: 'relayed',
        relayId: relay.relayId,
        daemon: { instance: original.launchNonce, pid: process.pid, startedAtMs },
        agent: {
          hostId: LOCAL_EXECUTION_HOST_ID,
          pid: process.pid,
          processStartTimeMs: startedAtMs,
          spawnToken: 'fixture-spawn'
        }
      }
    }
    await expect(providerRelayRunLiveness(record, { observe: true })).resolves.toBe('unknown')
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: null })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    await expect(providerRelayChannel(original.client).close(relay.relayId)).resolves.toEqual({
      closed: true
    })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'retired' })
  })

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
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    expect(originalRetirement).toMatchObject({ retiring: true })
    expect(replacement).toBeDefined()
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: 0 })
    expect(original.client.getDaemonIdentity()?.launchNonce).toBe(replacement?.launchNonce)
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    await expect(replacement?.spawn('replacement-still-accepting')).resolves.toHaveProperty(
      'relayId'
    )
  })

  it('refuses atomic retirement for a relay admitted after the stop census', async () => {
    const current = await (await daemon()).start()
    replaceDaemonProvider(current.adapter)
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: 0 })
    const realRequest = current.client.request.bind(current.client)
    let admitted: string | undefined
    vi.spyOn(current.client, 'request').mockImplementation(
      async (type, payload, timeout, signal) => {
        if (type === 'shutdownIfIdle') {
          admitted = (await current.spawn('admitted-after-census')).relayId
        }
        return realRequest(type, payload, timeout, signal)
      }
    )
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({
      retirement: 'live',
      liveSessions: 1
    })
    expect(admitted).toBeDefined()
    await expect(current.client.request('relayList', {})).resolves.toMatchObject({
      relays: [{ relayId: admitted, exit: null }]
    })
  })

  it('does not count a relay-capable owner whose hello lost its identity', async () => {
    const current = await (await daemon()).start()
    replaceDaemonProvider(current.adapter)
    vi.spyOn(current.client, 'getDaemonIdentity').mockReturnValue(null)
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: null })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
  })
})
