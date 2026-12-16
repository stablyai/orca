import '../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, rename, writeFile, rm, unlink, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { ProviderRelay } from '../../daemon/provider-relay/provider-relay'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import { registerReattachableProviderRelayAgent } from '../../provider-relay/provider-relay-launch-inventory'
import {
  retainProviderRelay,
  settleProviderRelay,
  trackManagedProviderRelayOwnership
} from '../../provider-relay/provider-relay-ownership'
import { spawnSettlingUnanswered } from '../../provider-relay/provider-relay-unanswered-spawn'
import { installProviderRelayRoute } from '../../provider-relay/provider-relay-route'
import { providerRelayRunLiveness } from '../../provider-relay/provider-relay-run-liveness'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { collectOrcadTerminalCensus, listOrcadDaemonWork } from './orcad-terminal-census'
import { createRelayCensusDaemon } from '../daemon/orcad-relay-census.test-fixture'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { discoverNewerProtocolHolds } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import { newerDaemonRelayClients } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { DaemonPtyRouter } from '../../daemon/providers/routing/daemon-pty-router'
import type { ListSessionsResult } from '../../daemon/protocol/daemon-rpc-contract'
import {
  disconnectDaemon,
  readDaemonProviderLifecycle,
  shutdownDaemon,
  listLiveDaemonPtyIds,
  replaceDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { planOrcadUpdate } from '../../managed-server/activation/orcad-update-plan'
import { emptyOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { rollbackRecountRefusal } from '../../managed-server/lifecycle/orcad-rollback-admission'
import { countOrcadTerminals } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { idleStopMayReleaseWslHolder } from '../instance-lock/orcad-wsl-holder-release'
import { retireOrcadDaemonIfIdle } from '../daemon/orcad-daemon-retirement'
import { assertWorkspaceAcceptsNewPty } from '../../ipc/pty/host-env/spawn-cwd'
import {
  loadWslMoveFence,
  WslMoveProjectFencedError
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { ProviderRelayListResult } from '../../daemon/protocol/daemon-provider-relay-protocol'

import { idleHost } from './orcad-idle-host.test-fixture'
import { releaseDaemonAdoptionLease } from '../../daemon/launch/daemon-endpoint-adoption'
import { tmpdir } from 'node:os'
import * as windows from '../../windows/windows-process-table'
import * as inspection from '../../daemon/endpoint/identity/daemon-process-inspection'
import * as endpoint from '../../daemon/endpoint/publication/daemon-endpoint-probe'
import { collectTerminalDaemonHealth } from './orcad-health'
import { readTerminalDaemonLiveness } from '../../daemon/health/daemon-liveness-report'
import { readDaemonBridgeSessions } from '../../agent-hooks/wsl-relay/wsl-bridge-daemon-sessions'
import { createOrcadIdleTerminalPorts } from '../host-lifecycle/idle-exit/orcad-managed-idle-exit-host'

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

  it('retains a late retirement receipt when the accepted generation still covers all starts', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const current = await (await daemon()).start()
    replaceDaemonProvider(current.adapter)
    const controller = new AbortController()
    const request = current.client.request.bind(current.client)
    vi.spyOn(current.client, 'request').mockImplementation(async (type, ...args) => {
      const reply = await request(type, ...args)
      if (type === 'shutdownIfIdle') {
        expect(reply).toMatchObject({ retiring: true })
        controller.abort()
      }
      return reply
    })
    const outcome = await retireOrcadDaemonIfIdle({ signal: controller.signal })
    await expect(outcome.lateRetirement).resolves.toBe(true)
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

  it('keeps a finished relay recorded until the same daemon inventory is empty', async () => {
    const current = await (await daemon()).start()
    replaceDaemonProvider(current.adapter)
    const relay = await current.spawn('finished-retained-relay')
    // Seed a retained row while its exit is delivered and its output drains.
    const release = vi.spyOn(ProviderRelay.prototype, 'finished', 'get').mockReturnValue(false)
    try {
      await current.client.request('relayAttach', { relayId: relay.relayId, fromSeq: 0 })
      relay.exit()
      relay.endOutput()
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
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    await expect(
      current.client.request<ProviderRelayListResult>('relayList', {})
    ).resolves.toMatchObject({
      daemonInstance: current.launchNonce,
      relays: [{ relayId: relay.relayId, exitDelivered: true, outputEnded: true }]
    })

    await expect(current.client.request('relayClose', { relayId: relay.relayId })).resolves.toEqual(
      {
        closed: true
      }
    )
    await expect(
      current.client.request<ProviderRelayListResult>('relayList', {})
    ).resolves.toMatchObject({
      daemonInstance: current.launchNonce,
      relays: []
    })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'retired' })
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

describe.skipIf(process.platform === 'win32')('idle managed daemon lifetime', () => {
  it.each(['stale', 'unlinked'])(
    'excludes only a verified exit with a %s PID record and recovers on demand',
    async (record) => {
      const { adapter, identity, pidPath, kill } = await idleHost(cleanups)
      await kill()
      if (record === 'unlinked') {
        await unlink(pidPath)
      }
      if (record === 'stale') {
        expect(await collectTerminalDaemonHealth()).toMatchObject({ state: 'absent' })
      }
      const census = await collectOrcadTerminalCensus(0)
      expect(census).not.toHaveProperty('liveRelays')
      expect(census).toEqual({
        liveSessions: null,
        startedSinceActivation: null,
        daemonProtocolVersion: null,
        inProcessSessions: 0
      })
      expect(
        planOrcadUpdate({
          census: { ...census, answered: true },
          candidateDaemonProtocol: {
            protocolVersion: PROTOCOL_VERSION,
            previousProtocolVersions: []
          },
          record: { ...emptyOrcadActivationRecord(), active: 'old' },
          candidateVersion: 'new',
          hostDaemonProtocols: [],
          force: true
        })
      ).toMatchObject({ action: 'proceed', preservesLiveDaemon: false })
      expect(await readDaemonProviderLifecycle()).toMatchObject({
        kind: 'exited',
        pid: identity.pid
      })
      expect(await listOrcadDaemonWork(adapter)).toMatchObject({ kind: 'absent' })
      const retirement = await retireOrcadDaemonIfIdle()
      expect(retirement.retirement).toBe('unverifiable')
      const wsl = { ORCA_WSL_ORCAD_HOST: '1' }
      expect(idleStopMayReleaseWslHolder(wsl, retirement)).toBe(true)
      expect(await collectTerminalDaemonHealth()).toMatchObject({
        state: 'absent',
        selfTest: { verdict: 'no-daemon' }
      })
      expect(await readTerminalDaemonLiveness()).toMatchObject({
        verdict: 'exited',
        pid: identity.pid
      })
      expect(await readDaemonBridgeSessions('Ubuntu')).toBe('none')
      const idle = await createOrcadIdleTerminalPorts()
      const listing = await idle.listTerminals()
      expect(listing).toEqual([])
      const unavailable = vi.spyOn(endpoint, 'probeSocketConnect').mockResolvedValueOnce('unknown')
      expect(await idle.hasDaemon(listing)).toBe(false)
      await expect(idle.hasDaemon()).rejects.toThrow()
      unavailable.mockRestore()
      expect(await listLiveDaemonPtyIds()).toBeNull()
      const held = Promise.withResolvers<'refused'>()
      const started = Promise.withResolvers<void>()
      vi.spyOn(endpoint, 'probeSocketConnect').mockImplementationOnce(() => {
        started.resolve()
        return held.promise
      })
      const duringSpawn = collectOrcadTerminalCensus(0)
      await started.promise
      const spawning = adapter.spawn({
        cols: 80,
        rows: 24,
        cwd: tmpdir(),
        shellOverride: '/bin/sh'
      })
      const terminal = await spawning
      held.resolve('refused')
      try {
        expect(idleStopMayReleaseWslHolder(wsl, retirement)).toBe(false)
        expect(await duringSpawn).toMatchObject({ liveRelays: null })
        const successor = adapter.getDaemonIdentity()!
        expect(successor.launchNonce).not.toBe(identity.launchNonce)
        expect(await listLiveDaemonPtyIds()).toEqual([terminal.id])
        expect(await collectOrcadTerminalCensus(0)).toMatchObject({
          liveSessions: 1,
          liveRelays: 0
        })
        expect(await readTerminalDaemonLiveness()).toMatchObject({
          verdict: 'live',
          pid: successor.pid
        })
        expect(await collectTerminalDaemonHealth()).toMatchObject({ pid: successor.pid })
        expect(await idle.hasDaemon()).toBe(true)
      } finally {
        await adapter.shutdown(terminal.id, { immediate: true })
      }
    },
    30000
  )

  // The fixture launches and reaps a real daemon before simulating the Windows snapshot.
  it('requires fresh Windows identity evidence even when command lines are unavailable', async () => {
    const { kill, identity } = await idleHost(cleanups)
    await kill()
    vi.spyOn(endpoint, 'probeSocketConnect').mockResolvedValue('refused')
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.spyOn(windows, 'readWindowsProcessTableFresh').mockRejectedValue(
      new Error('command lines unavailable')
    )
    const self = { pid: process.pid, ppid: process.ppid, name: 'host' }
    await expect(windows.readNativeWindowsProcessIdentityTableFresh()).rejects.toThrow()
    vi.spyOn(windows, 'readNativeWindowsProcessIdentityTableFresh')
      .mockRejectedValueOnce(new Error('missing binding'))
      .mockRejectedValueOnce(new Error('incomplete snapshot'))
      .mockResolvedValueOnce([self, { ...self, pid: identity.pid }])
      .mockResolvedValueOnce([self])
    for (let i = 0; i < 3; i++) {
      expect(await readDaemonProviderLifecycle()).toMatchObject({ kind: 'uncertainty' })
    }
    expect(await readDaemonProviderLifecycle()).toMatchObject({ kind: 'exited', pid: identity.pid })
  }, 30000)

  // Start a separate daemon without first publishing an exit marker.
  it('discards an installed inventory after the same adapter authenticates a successor', async () => {
    const { kill, successor } = await idleHost(cleanups)
    const view = await readDaemonProviderLifecycle()
    if (view.kind !== 'installed') {
      throw new Error('expected a live daemon')
    }
    await kill()
    const next = successor()
    await next.ensureRunning()
    try {
      expect(await listLiveDaemonPtyIds()).toEqual([])
      expect(view.isCurrent()).toBe(false)
    } finally {
      releaseDaemonAdoptionLease(next.getHandle())
    }
  }, 30000)

  // Two independent daemon processes must complete their authenticated handshakes.
  it('discards cancelled and outdated exit reads across a successor hello', async () => {
    const { kill, adapter, successor, spawner } = await idleHost(cleanups)
    await kill()
    vi.spyOn(endpoint, 'probeSocketConnect')
      .mockResolvedValueOnce('refused')
      .mockResolvedValueOnce('connected')
    expect(await readDaemonProviderLifecycle()).toMatchObject({ kind: 'uncertainty' })
    const stop = new AbortController()
    const cancelled = collectOrcadTerminalCensus(0, stop.signal)
    stop.abort(new Error('cancelled proof'))
    await expect(cancelled).rejects.toThrow('cancelled proof')
    const first = Promise.withResolvers<'refused'>()
    vi.spyOn(endpoint, 'probeSocketConnect')
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce('connected')
    const stale = collectOrcadTerminalCensus(0)
    expect(await readDaemonProviderLifecycle()).toMatchObject({ kind: 'installed' })
    first.resolve('refused')
    expect(await stale).toMatchObject({ liveRelays: null })
    const before = await collectOrcadTerminalCensus(0)
    expect(before).not.toHaveProperty('liveRelays')
    const prior = await listOrcadDaemonWork(adapter)
    const owner = spawner.getHandle()
    const next = successor()
    await next.ensureRunning()
    const delayed = Promise.withResolvers<'refused'>()
    vi.spyOn(endpoint, 'probeSocketConnect').mockReturnValueOnce(delayed.promise)
    const old = collectOrcadTerminalCensus(0)
    expect(await collectTerminalDaemonHealth()).toMatchObject({ state: 'degraded', pid: null })
    expect(prior?.isCurrent()).toBe(false)
    expect(await collectOrcadTerminalCensus(0)).toMatchObject({ liveSessions: 0, liveRelays: 0 })
    releaseDaemonAdoptionLease(next.getHandle())
    delayed.resolve('refused')
    expect(await old).toMatchObject({ liveRelays: null })
    expect(adapter.getDaemonIdentity()?.pid).toBe(next.getHandle()?.authenticatedIdentity?.pid)
    expect(spawner.getHandle()).toBe(owner)
    expect(await collectOrcadTerminalCensus(0)).toMatchObject({ liveSessions: 0, liveRelays: 0 })
  }, 30000)

  // This exercises process teardown and a replacement daemon launch under CI load.
  it('withholds absence while the process, endpoint, ownership or replacement is uncertain', async () => {
    const { adapter, identity, client, spawner, pidPath, socketPath, kill } =
      await idleHost(cleanups)
    const unknown = async () =>
      expect(await collectOrcadTerminalCensus(0)).toMatchObject({
        liveRelays: null,
        liveSessions: null
      })
    // Keep the original process alive after the adapter loses its last connection.
    const witness = new DaemonClient(client)
    await witness.ensureConnected()
    cleanups.unshift(async () => witness.disconnect())
    await rename(socketPath, `${socketPath}.lost`)
    client.disconnect()
    await unknown()
    expect(await readDaemonBridgeSessions('Ubuntu')).toBe('unverifiable')
    const handle = spawner.getHandle()
    expect(await listLiveDaemonPtyIds()).toBeNull()
    const idle = await createOrcadIdleTerminalPorts()
    await expect(idle.listTerminals()).rejects.toThrow()
    expect(
      idleStopMayReleaseWslHolder({ ORCA_WSL_ORCAD_HOST: '1' }, await retireOrcadDaemonIfIdle())
    ).toBe(false)
    if (process.platform === 'linux') {
      const original = await readFile(pidPath, 'utf8')
      await writeFile(pidPath, JSON.stringify({ ...JSON.parse(original), linuxStartTicks: '1' }))
      expect(await readTerminalDaemonLiveness()).toMatchObject({
        verdict: 'exited',
        pid: identity.pid
      })
      await unknown()
      const denied = vi
        .spyOn(inspection, 'inspectProcessSignal')
        .mockReturnValue('permission_denied')
      expect(await readTerminalDaemonLiveness()).toMatchObject({
        verdict: 'exited',
        pid: identity.pid
      })
      await unknown()
      await writeFile(pidPath, original)
      expect(await readTerminalDaemonLiveness()).toMatchObject({ verdict: 'unverifiable' })
      denied.mockRestore()
    }
    expect(spawner.getHandle()).toBe(handle)
    await kill()
    const text = await readFile(pidPath, 'utf8')
    await writeFile(pidPath, '{')
    await unknown()
    await unlink(pidPath)
    await mkdir(pidPath)
    await unknown()
    await rm(pidPath, { recursive: true })
    await writeFile(pidPath, JSON.stringify({ ...identity, launchNonce: 'other' }))
    await unknown()
    await writeFile(pidPath, text)
    vi.spyOn(endpoint, 'probeSocketConnect').mockResolvedValueOnce('unknown')
    await unknown()
    vi.spyOn(inspection, 'inspectProcessSignal')
      .mockReturnValueOnce('unavailable')
      .mockReturnValueOnce('occupied')
    await unknown()
    await unknown()
    const newer = await daemon(PROTOCOL_VERSION + 1)
    await newer.start()
    await discoverNewerProtocolHolds(newer.dir)
    await unknown()
    await discoverNewerProtocolHolds('/no-orca-relay-census-test-endpoint')
    const absence = await listOrcadDaemonWork(adapter)
    expect(absence?.kind).toBe('absent')
    const empty = await idle.listTerminals()
    retainProviderRelay(identity.launchNonce, 'unsettled')
    await expect(idle.hasDaemon(empty)).rejects.toThrow()
    expect(absence?.isCurrent()).toBe(false)
    await unknown()
    settleProviderRelay(identity.launchNonce, 'unsettled')
    const verified = await listOrcadDaemonWork(adapter)
    expect(verified?.kind).toBe('absent')
    const late = collectOrcadTerminalCensus(0)
    spawner.resetHandle()
    expect(await late).toMatchObject({ liveRelays: null })
    expect(verified?.isCurrent()).toBe(false)
    await unknown()
    await spawner.ensureRunning()
    expect(await collectOrcadTerminalCensus(0)).toMatchObject({ liveSessions: 0, liveRelays: 0 })
    releaseDaemonAdoptionLease(spawner.getHandle())
    expect(adapter.getDaemonIdentity()?.launchNonce).not.toBe(identity.launchNonce)
    await shutdownDaemon()
    expect(await readDaemonProviderLifecycle()).toMatchObject({ kind: 'never-installed' })
  }, 30000)
})
