import '../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { ProviderRelay } from '../../daemon/provider-relay/provider-relay'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import { registerReattachableProviderRelayAgent } from '../../provider-relay/provider-relay-launch-inventory'
import {
  captureProviderRelayObservation,
  retainProviderRelay,
  trackManagedProviderRelayOwnership
} from '../../provider-relay/provider-relay-ownership'
import { spawnSettlingUnanswered } from '../../provider-relay/provider-relay-unanswered-spawn'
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
import type { ListSessionsResult } from '../../daemon/protocol/daemon-rpc-contract'
import {
  disconnectDaemon,
  listLiveDaemonPtyIds,
  replaceDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { planOrcadUpdate } from '../../managed-server/activation/orcad-update-plan'
import { emptyOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { rollbackRecountRefusal } from '../../managed-server/lifecycle/orcad-rollback-admission'
import { countOrcadTerminals } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { retireOrcadDaemonIfIdle } from '../daemon/orcad-daemon-retirement'
import { assertWorkspaceAcceptsNewPty } from '../../ipc/pty/host-env/spawn-cwd'
import {
  loadWslMoveFence,
  WslMoveProjectFencedError
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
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

function stubSubprocess() {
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
    terminateOwnedTree: () => 'unavailable' as const,
    onExit(callback: (code: number) => void) {
      onExit = callback
    }
  }
}

describe.skipIf(process.platform === 'win32')('managed kept-chat census', () => {
  it('refuses a legacy split census when a new PTY replaces one of two relays between reads', async () => {
    const current = await (await daemon()).start()
    const legacy = await (await daemon(PROTOCOL_VERSION - 1, stubSubprocess)).start()
    replaceDaemonProvider(
      new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
    )
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: 0,
      liveRelays: 0
    })

    const relay = await legacy.spawn('before-pty')
    await legacy.spawn('surviving-relay')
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
      liveSessions: 2,
      liveRelays: 2
    })
    handoff = true
    const census = await collectOrcadTerminalCensus(0)
    expect(census).toMatchObject({ liveSessions: null, liveRelays: null })
    expect(rollbackRecountRefusal(census, false)).toMatchObject({ outcome: 'refused' })
    expect((await request<ListSessionsResult>('listSessions', undefined)).sessions).toMatchObject([
      { sessionId: 'handoff-pty', isAlive: true }
    ])
  })

  it('refuses a zero assembled across generations while the already-read owner admits a relay', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const current = await (await daemon()).start()
    const legacy = await (await daemon(PROTOCOL_VERSION - 1)).start()
    replaceDaemonProvider(
      new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
    )
    const currentRead = Promise.withResolvers<void>()
    const currentRequest = current.client.request.bind(current.client)
    const legacyRequest = legacy.client.request.bind(legacy.client)
    vi.spyOn(current.client, 'request').mockImplementationOnce(async (...args) => {
      const reply = await currentRequest(...args)
      currentRead.resolve()
      expect(reply).toMatchObject({ liveRelays: 0 })
      return reply
    })
    vi.spyOn(legacy.client, 'request').mockImplementationOnce(async (...args) => {
      await currentRead.promise
      await spawnSettlingUnanswered(
        providerRelayChannel(current.client),
        'during-census',
        async () => ({
          relayId: (await current.spawn('during-census')).relayId,
          pid: process.pid,
          daemonInstance: current.launchNonce
        })
      )
      return legacyRequest(...args)
    })
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: null,
      liveRelays: null
    })
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveRelays: 1 })
  })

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
      hostStopped() {},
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
    const legacy = await (await daemon(PROTOCOL_VERSION - 1)).start()
    replaceDaemonProvider(
      new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
    )
    const older = await (await daemon()).start()
    const relay = await older.spawn('late-captured-owner')
    const connect = current.client.ensureConnected.bind(current.client)
    const retire = current.adapter.requestIdleRetirement.bind(current.adapter)
    vi.spyOn(current.adapter, 'requestIdleRetirement').mockImplementationOnce((...args) => {
      vi.spyOn(current.client, 'ensureConnected').mockImplementationOnce(async () => {
        await connect()
        retainProviderRelay(older.launchNonce, relay.relayId)
      })
      return retire(...args)
    })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    await expect(current.spawn('still-accepting')).resolves.toHaveProperty('relayId')
  })

  it('keeps an accepted target receipt separate from the late global retirement verdict', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const current = await (await daemon()).start()
    const legacy = await (await daemon(PROTOCOL_VERSION - 1)).start()
    const router = new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
    replaceDaemonProvider(router)
    const outside = await (await daemon()).start()
    const kept = await outside.spawn('newly-observed-owner')
    const controller = new AbortController()
    const bothAccepted = Promise.withResolvers<void>()
    let accepted = 0
    for (const { client } of [current, legacy]) {
      const request = client.request.bind(client)
      vi.spyOn(client, 'request').mockImplementation(async (type, ...args) => {
        const reply = await request(type, ...args)
        if (type === 'shutdownIfIdle') {
          expect(reply).toMatchObject({ retiring: true })
          if (++accepted === 2) {
            retainProviderRelay(outside.launchNonce, kept.relayId)
            controller.abort()
            bothAccepted.resolve()
          }
          await bothAccepted.promise
        }
        return reply
      })
    }
    const outcome = await retireOrcadDaemonIfIdle({ signal: controller.signal })
    expect(outcome.retirement).toBe('unverifiable')
    await expect(outcome.lateRetirement).resolves.toBe(false)
    expect(current.adapter.hasRetiredForIdle()).toBe(true)
    expect(router.retirement.admissionClosed).toBe(true)
    await expect(outside.client.request('relayList', {})).resolves.toMatchObject({
      relays: [{ relayId: kept.relayId }]
    })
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

  it('keeps draining or attached relays, then reclaims a finished relay before atomic retirement', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const current = await (await daemon()).start()
    replaceDaemonProvider(current.adapter)
    const listing = () => current.client.request<ProviderRelayListResult>('relayList', {})
    const relay = await current.spawn('finished-retained-relay')
    retainProviderRelay(current.launchNonce, relay.relayId)

    relay.exit()
    expect((await listing()).relays[0].outputEnded).toBeUndefined()
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({
      retirement: 'live',
      liveSessions: 1
    })

    relay.endOutput()
    await expect.poll(async () => (await listing()).relays[0].outputEnded).toBe(true)
    // Seed a retained row while its exit is delivered and its output drains.
    const release = vi.spyOn(ProviderRelay.prototype, 'finished', 'get').mockReturnValue(false)
    try {
      await current.client.request('relayAttach', { relayId: relay.relayId, fromSeq: 0 })
      await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({
        retirement: 'live',
        liveSessions: 1
      })
      await current.client.request('relayDetach', { relayId: relay.relayId })
    } finally {
      release.mockRestore()
    }
    await expect(
      current.client.request<ListSessionsResult>('listSessions', undefined)
    ).resolves.toMatchObject({ liveRelays: 1, outstandingRelays: 0 })
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: 0,
      liveRelays: 0
    })

    const realRequest = current.client.request.bind(current.client)
    let mode: 'older-host' | 'missing-receipt' | 'real' = 'older-host'
    const closePayloads: unknown[] = []
    vi.spyOn(current.client, 'request').mockImplementation(
      async (type, payload, timeout, signal) => {
        if (type === 'relayList' && mode === 'older-host') {
          const reply = await realRequest<ProviderRelayListResult>(type, payload, timeout, signal)
          return { ...reply, closesFinishedRelays: undefined }
        }
        if (type === 'relayClose') {
          closePayloads.push(payload)
          if (mode === 'missing-receipt') {
            return { closed: true, relayId: relay.relayId }
          }
        }
        return realRequest(type, payload, timeout, signal)
      }
    )

    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    expect(closePayloads).toHaveLength(0)

    mode = 'missing-receipt'
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    expect(closePayloads).toEqual([{ relayId: relay.relayId, finishedOn: current.launchNonce }])
    expect(captureProviderRelayObservation(current.launchNonce, relay.relayId)).not.toBeNull()

    mode = 'real'
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({
      retirement: 'retired',
      liveSessions: 0
    })
    expect(captureProviderRelayObservation(current.launchNonce, relay.relayId)).toBeNull()
  })

  it('refuses reclamation for unread, late-admitted, or unproven relays', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const current = await (await daemon()).start()
    replaceDaemonProvider(current.adapter)
    const listing = () => current.client.request<ProviderRelayListResult>('relayList', {})

    const unread = await current.spawn('unread')
    unread.write('{"method":"fixture"}\n')
    unread.exit()
    unread.endOutput()
    await expect.poll(async () => (await listing()).relays[0].nextSeq).toBe(2)
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({
      retirement: 'live',
      liveSessions: 1
    })
    await expect(listing()).resolves.toMatchObject({
      relays: [{ relayId: unread.relayId, ackedSeq: 0 }]
    })
    await current.client.request('relayClose', { relayId: unread.relayId })

    const reclaimed = await current.spawn('reclaimed-before-late-admission')
    reclaimed.exit()
    reclaimed.endOutput()
    await expect.poll(async () => (await listing()).relays[0].outputEnded).toBe(true)
    const releaseReclaimed = vi
      .spyOn(ProviderRelay.prototype, 'finished', 'get')
      .mockReturnValue(false)
    try {
      await current.client.request('relayAttach', { relayId: reclaimed.relayId, fromSeq: 0 })
      await current.client.request('relayDetach', { relayId: reclaimed.relayId })
    } finally {
      releaseReclaimed.mockRestore()
    }
    const realRequest = current.client.request.bind(current.client)
    let lateRelayId: string | undefined
    const closeSpy = vi
      .spyOn(current.client, 'request')
      .mockImplementation(async (type, payload, timeout, signal) => {
        const reply = await realRequest(type, payload, timeout, signal)
        if (type === 'relayClose' && !lateRelayId) {
          const admitted = await spawnSettlingUnanswered(
            providerRelayChannel(current.client),
            'late-during-reclaim',
            async () => ({
              relayId: (await current.spawn('late-during-reclaim')).relayId,
              pid: process.pid,
              daemonInstance: current.launchNonce
            })
          )
          if ('relayId' in admitted) {
            lateRelayId = admitted.relayId
          }
        }
        return reply
      })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    closeSpy.mockRestore()
    expect(lateRelayId).toBeDefined()
    await expect(listing()).resolves.toMatchObject({
      relays: [{ relayId: lateRelayId, exit: null }]
    })
    await current.client.request('relayClose', { relayId: lateRelayId })

    const unproven = await current.spawn('unproven', 'unverifiable')
    unproven.exit()
    unproven.endOutput()
    await expect.poll(async () => (await listing()).relays[0].outputEnded).toBe(true)
    const releaseUnproven = vi
      .spyOn(ProviderRelay.prototype, 'finished', 'get')
      .mockReturnValue(false)
    try {
      await current.client.request('relayAttach', { relayId: unproven.relayId, fromSeq: 0 })
      await current.client.request('relayDetach', { relayId: unproven.relayId })
    } finally {
      releaseUnproven.mockRestore()
    }
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    await expect(listing()).resolves.toMatchObject({
      relays: [{ relayId: unproven.relayId, treeCloseUnproven: true }]
    })
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveRelays: 1 })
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

  it('drops its daemon inventory as soon as its caller stops', async () => {
    const current = await (await daemon()).start()
    replaceDaemonProvider(current.adapter)
    const realRequest = current.client.request.bind(current.client)
    const inventory = Promise.withResolvers<AbortSignal | undefined>()
    vi.spyOn(current.client, 'request').mockImplementation((type, payload, timeout, signal) => {
      if (type !== 'listSessions') {
        return realRequest(type, payload, timeout, signal)
      }
      // A daemon that never answers: only the request's own signal ends it.
      inventory.resolve(signal)
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason))
      })
    })
    const stop = new AbortController()
    const census = collectOrcadTerminalCensus(0, stop.signal)
    const inventorySignal = await inventory.promise

    stop.abort(new Error('This server is stopping.'))

    expect(inventorySignal?.aborted).toBe(true)
    await expect(census).rejects.toThrow(/stopping/)
  })

  it('does not count a relay-capable owner whose hello lost its identity', async () => {
    const current = await (await daemon()).start()
    replaceDaemonProvider(current.adapter)
    vi.spyOn(current.client, 'getDaemonIdentity').mockReturnValue(null)
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: null })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
  })

  it('queries one named session or the full inventory through listLiveDaemonPtyIds', async () => {
    const fixture = await daemon(PROTOCOL_VERSION, stubSubprocess)
    const current = await fixture.start()
    replaceDaemonProvider(current.adapter)
    await current.client.request('createOrAttach', { sessionId: 'pty-a', cols: 80, rows: 24 })
    await current.client.request('createOrAttach', { sessionId: 'pty-b', cols: 80, rows: 24 })
    const listProcesses = vi.spyOn(current.adapter, 'listProcesses')

    await expect(listLiveDaemonPtyIds(['pty-a'])).resolves.toEqual(['pty-a'])
    expect(listProcesses).toHaveBeenLastCalledWith({ ptyIds: ['pty-a'], targetOwnerOnly: true })
    await expect(listLiveDaemonPtyIds(['dead'])).resolves.toEqual([])
    expect((await listLiveDaemonPtyIds())?.sort()).toEqual(['pty-a', 'pty-b'])
    expect(listProcesses).toHaveBeenLastCalledWith(undefined)

    // The WSL move fence routes through the same targeted liveness helper.
    const fencedUserData = join(fixture.dir, 'fenced-wsl')
    await mkdir(join(fencedUserData, 'orcad-migration-cutovers-wsl'), { recursive: true })
    await writeFile(join(fencedUserData, 'orcad-migration-cutovers-wsl', 'corrupt.json'), '{')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    loadWslMoveFence(fencedUserData)
    try {
      const fencedCwd = '\\\\wsl$\\Ubuntu\\proj'
      await expect(
        assertWorkspaceAcceptsNewPty(undefined, undefined, 'pty-a', fencedCwd)
      ).resolves.toBeUndefined()
      expect(listProcesses).toHaveBeenLastCalledWith({ ptyIds: ['pty-a'], targetOwnerOnly: true })
      await expect(
        assertWorkspaceAcceptsNewPty(undefined, undefined, 'dead', fencedCwd)
      ).rejects.toBeInstanceOf(WslMoveProjectFencedError)
      const callsBefore = listProcesses.mock.calls.length
      await expect(
        assertWorkspaceAcceptsNewPty(undefined, undefined, undefined, fencedCwd)
      ).rejects.toBeInstanceOf(WslMoveProjectFencedError)
      expect(listProcesses).toHaveBeenCalledTimes(callsBefore)

      await disconnectDaemon()
      await expect(listLiveDaemonPtyIds(['pty-a'])).resolves.toBeNull()
      await expect(
        assertWorkspaceAcceptsNewPty(undefined, undefined, 'pty-a', fencedCwd)
      ).rejects.toBeInstanceOf(WslMoveProjectFencedError)
    } finally {
      loadWslMoveFence(fixture.dir)
    }
  })
})
