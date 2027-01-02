import '../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { spawnSync } from 'node:child_process'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import {
  providerRelayStartsCovered,
  retainProviderRelay,
  trackManagedProviderRelayOwnership
} from '../../provider-relay/provider-relay-ownership'
import { spawnSettlingUnanswered } from '../../provider-relay/provider-relay-unanswered-spawn'
import { installProviderRelayRoute } from '../../provider-relay/provider-relay-route'
import { collectOrcadTerminalCensus } from './orcad-terminal-census'
import { createRelayCensusDaemon } from '../daemon/orcad-relay-census.test-fixture'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { discoverNewerProtocolHolds } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import { newerDaemonRelayClients } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { DaemonPtyRouter } from '../../daemon/providers/routing/daemon-pty-router'
import type { ListSessionsResult } from '../../daemon/protocol/daemon-rpc-contract'
import {
  disconnectDaemon,
  installDaemonProvider,
  replaceDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { planOrcadUpdate } from '../../managed-server/activation/orcad-update-plan'
import { emptyOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { rollbackRecountRefusal } from '../../managed-server/lifecycle/orcad-rollback-admission'
import {
  countOrcadTerminals,
  OrcadTerminalCensusSchema
} from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { retireOrcadDaemonIfIdle } from '../daemon/orcad-daemon-retirement'
import type { ProviderRelayListResult } from '../../daemon/protocol/daemon-provider-relay-protocol'
import { DaemonRequestTimeoutError } from '../../daemon/protocol/daemon-errors'
import { cleanupDaemonForProtocol } from '../../daemon/launch/daemon-protocol-cleanup'
import { getDaemonPidPath, getDaemonTokenPath } from '../../daemon/launch/daemon-spawner'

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
    expect(census).toMatchObject({
      liveSessions: null,
      liveRelays: null,
      unverifiableCause: {
        stage: 'relay_inventory_mismatch',
        protocolVersion: PROTOCOL_VERSION - 1
      }
    })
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
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: null,
      unverifiableCause: {
        stage: 'held_newer_relay_failed',
        protocolVersion: PROTOCOL_VERSION + 1
      }
    })
    const replacement = await retained.start()
    await replacement.spawn('different-relay-with-same-count')
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: null,
      liveRelays: null
    })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
  })

  it('censuses the replacement of a retired daemon that lost a spawn reply', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const retiring = await daemon()
    const first = await retiring.start()
    replaceDaemonProvider(first.adapter)
    await expect(
      spawnSettlingUnanswered(providerRelayChannel(first.client), 'lost-reply', async () => {
        throw new DaemonRequestTimeoutError('spawn reply lost')
      })
    ).rejects.toThrow()
    let stopped: Promise<void> | undefined
    const retire = () =>
      cleanupDaemonForProtocol(retiring.dir, PROTOCOL_VERSION, undefined, {
        idleOnly: true,
        existingClient: first.client,
        keepClientOnBusy: true,
        onShutdownAccepted: () => {
          stopped = first
            .stop()
            .then(() => rm(getDaemonPidPath(retiring.dir, PROTOCOL_VERSION), { force: true }))
        }
      })
    const busy = await first.spawn('busy')
    await expect(retire()).resolves.toMatchObject({ idleOutcome: 'busy' })
    expect(providerRelayStartsCovered(new Set())).toBe(false)

    await first.client.request('relayClose', { relayId: busy.relayId })
    await expect(retire()).resolves.toMatchObject({ idleOutcome: 'retired' })
    await stopped
    replaceDaemonProvider((await retiring.start()).adapter)
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: 0 })
  })

  it('stays unverifiable when a daemon with a chat agent dies before answering idle retirement', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const crashing = await daemon()
    const first = await crashing.start()
    replaceDaemonProvider(first.adapter)
    await spawnSettlingUnanswered(providerRelayChannel(first.client), 'orphaned', async () => {
      const { relayId } = await first.spawn('orphaned')
      return { relayId, pid: process.pid, daemonInstance: first.launchNonce }
    })
    const request = first.client.request.bind(first.client)
    vi.spyOn(first.client, 'request').mockImplementationOnce(async (...args) => {
      await first.stop()
      await rm(getDaemonPidPath(crashing.dir, PROTOCOL_VERSION), { force: true })
      return request(...args)
    })
    await expect(
      cleanupDaemonForProtocol(crashing.dir, PROTOCOL_VERSION, undefined, {
        idleOnly: true,
        existingClient: first.client,
        // The fixture daemon shares this live process, so an exited process stands in for its pid.
        observedPid: spawnSync(process.execPath, ['--version']).pid
      })
    ).resolves.toMatchObject({ idleOutcome: 'retired' })
    replaceDaemonProvider((await crashing.start()).adapter)
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: null,
      unverifiableCause: { stage: 'owned_relay_start_uncovered', protocolVersion: null }
    })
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

  it('attributes unexited legacy errors and retires exited ones without split-brain', async () => {
    const current = await (await daemon()).start()
    const legacyFixture = await daemon(PROTOCOL_VERSION - 1, stubSubprocess)
    const legacy = await legacyFixture.start()
    const router = new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
    replaceDaemonProvider(router)
    const legacyIdentity = legacy.adapter.getLastAuthenticatedDaemonIdentity()
    const tokenPath = getDaemonTokenPath(legacyFixture.dir, PROTOCOL_VERSION - 1)
    const token = await readFile(tokenPath, 'utf8')

    await legacy.stop()
    // Keep the token on disk so reconnect fails at connect ENOENT, matching a dead daemon socket.
    await writeFile(tokenPath, token)
    const failed = await collectOrcadTerminalCensus(0)
    expect(failed).toMatchObject({
      liveSessions: null,
      liveRelays: null,
      inProcessSessions: 0,
      unverifiableCause: {
        stage: 'generation_inventory_failed',
        protocolVersion: PROTOCOL_VERSION - 1
      }
    })
    const causeKeys = Object.keys(failed.unverifiableCause ?? {}).sort()
    expect(causeKeys).toEqual(['protocolVersion', 'stage'])

    const exitedPid = spawnSync(process.execPath, ['--version']).pid
    if (!legacyIdentity || typeof exitedPid !== 'number') {
      throw new Error('Expected legacy identity and exited pid')
    }
    const identitySpy = vi
      .spyOn(legacy.adapter, 'getLastAuthenticatedDaemonIdentity')
      .mockReturnValue({ ...legacyIdentity, pid: exitedPid })
    const recovered = await collectOrcadTerminalCensus(0)
    expect(recovered).toMatchObject({ liveSessions: 0, liveRelays: 0 })
    expect(recovered.unverifiableCause).toBeUndefined()
    // Restore the live PID before listing so success requires ownerResolver.dropProvider().
    identitySpy.mockRestore()
    await expect(router.listProcesses()).resolves.toEqual([])
  })

  it('covers chat-only retained relays without reconnecting or disconnecting them', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const current = await (await daemon()).start()
    const chatOnly = await (await daemon(PROTOCOL_VERSION - 1)).start()
    const kept = await chatOnly.spawn('retained-chat')
    retainProviderRelay(chatOnly.launchNonce, kept.relayId)
    installDaemonProvider(null, current.adapter, new Set([chatOnly.client]))

    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: 1,
      liveRelays: 1,
      daemonProtocolVersion: PROTOCOL_VERSION - 1,
      daemonProtocolVersions: [PROTOCOL_VERSION - 1],
      inProcessSessions: 0
    })
    expect(chatOnly.client.isConnected()).toBe(true)
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({
      retirement: 'live',
      liveSessions: 1
    })

    await chatOnly.client.request('relayClose', { relayId: kept.relayId })
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: 0,
      liveRelays: 0,
      daemonProtocolVersions: []
    })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })

    chatOnly.client.disconnect()
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: null,
      liveRelays: null,
      unverifiableCause: {
        stage: 'retained_relay_inventory_failed',
        protocolVersion: PROTOCOL_VERSION - 1
      }
    })
    expect(chatOnly.client.isConnected()).toBe(false)
  })
})

it('tolerates unknown future unverifiableCause stages when parsing census payloads', () => {
  const base = {
    liveSessions: null,
    startedSinceActivation: null,
    daemonProtocolVersion: null,
    inProcessSessions: 0,
    liveRelays: null
  }
  const unknown = OrcadTerminalCensusSchema.parse({
    ...base,
    unverifiableCause: { stage: 'future_stage_v99', protocolVersion: 99 }
  })
  expect(unknown).toMatchObject(base)
  expect(unknown.unverifiableCause).toBeUndefined()
  expect(
    OrcadTerminalCensusSchema.parse({
      ...base,
      unverifiableCause: { stage: 'generation_inventory_failed', protocolVersion: 68 }
    })
  ).toMatchObject({
    ...base,
    unverifiableCause: { stage: 'generation_inventory_failed', protocolVersion: 68 }
  })
})
