import '../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import {
  providerRelayStartsCovered,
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
  replaceDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { planOrcadUpdate } from '../../managed-server/activation/orcad-update-plan'
import { emptyOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { rollbackRecountRefusal } from '../../managed-server/lifecycle/orcad-rollback-admission'
import { countOrcadTerminals } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { retireOrcadDaemonIfIdle } from '../daemon/orcad-daemon-retirement'
import type { ProviderRelayListResult } from '../../daemon/protocol/daemon-provider-relay-protocol'
import {
  DaemonConnectionLostError,
  DaemonRequestTimeoutError
} from '../../daemon/protocol/daemon-errors'
import {
  requestIdleRetirement,
  checkUnansweredIdleRetirement
} from '../../daemon/launch/daemon-idle-retirement'
import type * as IdleRetirement from '../../daemon/launch/daemon-idle-retirement'
import { cleanupDaemonForProtocol } from '../../daemon/launch/daemon-protocol-cleanup'

// The in-process fixture daemon shares this test process's pid, so its exit can't be proven by pid; only that wait is stubbed.
vi.mock('../../daemon/launch/daemon-idle-retirement', async (importOriginal) => {
  const actual = await importOriginal<typeof IdleRetirement>()
  return { ...actual, checkUnansweredIdleRetirement: vi.fn(actual.checkUnansweredIdleRetirement) }
})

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

  it('censuses the replacement after the launch-layer idle retirement retires a daemon that lost a spawn reply', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const retiring = await daemon()
    const first = await retiring.start()
    replaceDaemonProvider(first.adapter)
    // The daemon never started this spawn, so its start stays unanswered on this instance.
    await expect(
      spawnSettlingUnanswered(providerRelayChannel(first.client), 'lost-reply', async () => {
        throw new DaemonRequestTimeoutError('spawn reply lost')
      })
    ).rejects.toThrow()
    // The stale-bundle replacement retires the idle daemon with this sender, not the adapter's.
    // The adapter's client is the daemon's only connection, so the daemon accepts it as idle.
    await expect(requestIdleRetirement(first.client, undefined)).resolves.toBe(true)
    await first.stop()
    replaceDaemonProvider((await retiring.start()).adapter)
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: 0 })
  })

  it('censuses the replacement after an unobserved relay ends and the daemon expires it', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const retiring = await daemon()
    const first = await retiring.start()
    replaceDaemonProvider(first.adapter)
    let agent: Awaited<ReturnType<typeof first.spawn>> | undefined
    await spawnSettlingUnanswered(providerRelayChannel(first.client), 'detached', async () => {
      agent = await first.spawn('detached')
      return { relayId: agent.relayId, pid: process.pid, daemonInstance: first.launchNonce }
    })
    // No app observes the exit; the daemon keeps the ended relay until its retention expires it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      agent?.exit()
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000 + 1)
    } finally {
      vi.useRealTimers()
    }
    await expect(requestIdleRetirement(first.client, undefined)).resolves.toBe(true)
    await first.stop()
    replaceDaemonProvider((await retiring.start()).adapter)
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: 0 })
  })

  it('keeps a busy daemon start when it refuses idle retirement', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const current = await (await daemon()).start()
    replaceDaemonProvider(current.adapter)
    await expect(
      spawnSettlingUnanswered(providerRelayChannel(current.client), 'busy-lost', async () => {
        throw new DaemonRequestTimeoutError('spawn reply lost')
      })
    ).rejects.toThrow()
    // A live relay makes both retirement requests refused.
    await current.spawn('busy-live')
    await expect(requestIdleRetirement(current.client, undefined)).resolves.toBe(false)
    expect(providerRelayStartsCovered(new Set(['other-start']))).toBe(false)
  })

  it('settles the starts when only the second idle request answers retiring', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const retiring = await daemon()
    const first = await retiring.start()
    replaceDaemonProvider(first.adapter)
    await expect(
      spawnSettlingUnanswered(providerRelayChannel(first.client), 'second-answer', async () => {
        throw new DaemonRequestTimeoutError('spawn reply lost')
      })
    ).rejects.toThrow()
    const realRequest = first.client.request.bind(first.client)
    let refused = false
    vi.spyOn(first.client, 'request').mockImplementation(async (type, payload, timeout, signal) => {
      if (type === 'shutdownIfIdle' && !refused) {
        refused = true
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sender reads only `retiring`.
        return { retiring: false } as never
      }
      return realRequest(type, payload, timeout, signal)
    })
    await expect(requestIdleRetirement(first.client, undefined)).resolves.toBe(true)
    await first.stop()
    replaceDaemonProvider((await retiring.start()).adapter)
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: 0 })
  })

  it('settles the starts when an idle retirement reply is lost and the exit is proven', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const retiring = await daemon()
    const first = await retiring.start()
    replaceDaemonProvider(first.adapter)
    await expect(
      spawnSettlingUnanswered(providerRelayChannel(first.client), 'reply-lost', async () => {
        throw new DaemonRequestTimeoutError('spawn reply lost')
      })
    ).rejects.toThrow()
    const realRequest = first.client.request.bind(first.client)
    vi.spyOn(first.client, 'request').mockImplementation(async (type, payload, timeout, signal) => {
      if (type === 'shutdownIfIdle') {
        // The daemon accepts the retirement, but its reply never reaches the caller.
        await realRequest(type, payload, timeout, signal)
        throw new DaemonConnectionLostError('shutdownIfIdle reply lost')
      }
      return realRequest(type, payload, timeout, signal)
    })
    const stopped = first.idled.then(() => first.stop())
    // Exit stands proven once the daemon has shut down; the real wait for it is stubbed.
    vi.mocked(checkUnansweredIdleRetirement).mockImplementationOnce(async () => {
      await stopped
      return { cleaned: true, killedCount: 0, idleOutcome: 'retired' }
    })
    await expect(
      cleanupDaemonForProtocol(retiring.dir, PROTOCOL_VERSION, undefined, {
        idleOnly: true,
        existingClient: first.client
      })
    ).resolves.toMatchObject({ cleaned: true, idleOutcome: 'retired' })
    replaceDaemonProvider((await retiring.start()).adapter)
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: 0 })
  })

  it('keeps the starts when a lost idle reply is not proven retired', async () => {
    const ownership = trackManagedProviderRelayOwnership()
    cleanups.unshift(async () => ownership())
    const retiring = await daemon()
    const first = await retiring.start()
    replaceDaemonProvider(first.adapter)
    await expect(
      spawnSettlingUnanswered(providerRelayChannel(first.client), 'unproven-lost', async () => {
        throw new DaemonRequestTimeoutError('spawn reply lost')
      })
    ).rejects.toThrow()
    const realRequest = first.client.request.bind(first.client)
    vi.spyOn(first.client, 'request').mockImplementation(async (type, payload, timeout, signal) => {
      if (type === 'shutdownIfIdle') {
        await realRequest(type, payload, timeout, signal)
        throw new DaemonConnectionLostError('shutdownIfIdle reply lost')
      }
      return realRequest(type, payload, timeout, signal)
    })
    const stopped = first.idled.then(() => first.stop())
    // The daemon went away, but the exit is not proven as a retirement: the wait answers without `retired`.
    vi.mocked(checkUnansweredIdleRetirement).mockImplementationOnce(async () => {
      await stopped
      return { cleaned: false, killedCount: 0 }
    })
    await expect(
      cleanupDaemonForProtocol(retiring.dir, PROTOCOL_VERSION, undefined, {
        idleOnly: true,
        existingClient: first.client
      })
    ).resolves.toMatchObject({ cleaned: false })
    replaceDaemonProvider((await retiring.start()).adapter)
    // The unproven instance's start still covers the census, so it stays unverifiable.
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveSessions: null })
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
})
