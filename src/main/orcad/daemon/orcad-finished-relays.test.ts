import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Socket } from 'node:net'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../../daemon/protocol/daemon-provider-relay-protocol'
import { ProviderRelayHost } from '../../daemon/provider-relay/provider-relay-host'
import { answerProviderRelayRequest } from '../../daemon/provider-relay/provider-relay-requests'
import type { ConnectedDaemonClient } from '../../daemon/server/daemon-client-connections'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import {
  closeFinishedRelays,
  isExplicitRelayCloseProof,
  isRelayOutstanding,
  listRelaysByStart,
  type RelayListClient,
  type RelayStartListing
} from './orcad-finished-relays'
import { retireOrcadDaemonIfIdle } from './orcad-daemon-retirement'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function relay(overrides: Partial<ProviderRelayInfo> = {}): ProviderRelayInfo {
  return {
    relayId: 'r-1',
    chatKey: 'chat-1',
    agent: 'codex',
    pid: 4242,
    spawnedAtMs: 100,
    attached: false,
    exit: { code: 0, signal: null },
    nextSeq: 5,
    ackedSeq: 4,
    pendingCount: 0,
    outputEnded: true,
    ...overrides
  }
}

function makeStart(overrides: Partial<RelayStartListing> = {}): RelayStartListing {
  return {
    close: vi.fn(async () => ({ closed: true })),
    relays: [relay()],
    protocolVersion: 67,
    daemonInstance: 'start-67',
    sameStart: true,
    reportsOutputEnded: true,
    newer: false,
    ...overrides
  }
}

describe('orcad finished relays and retirement proof', () => {
  it('treats running, attached, unread, pending, draining, unproven-tree, pre-proof and unverified-start relays as outstanding', () => {
    expect(isRelayOutstanding(relay(), { reportsOutputEnded: true, sameStart: true })).toBe(false)
    expect(isRelayOutstanding(relay({ exit: null }))).toBe(true)
    expect(isRelayOutstanding(relay({ attached: true }))).toBe(true)
    expect(isRelayOutstanding(relay({ nextSeq: 6, ackedSeq: 4 }))).toBe(true)
    expect(isRelayOutstanding(relay({ pendingCount: 1 }))).toBe(true)
    expect(isRelayOutstanding(relay({ outputEnded: undefined }))).toBe(true)
    expect(isRelayOutstanding(relay({ treeCloseUnproven: true }))).toBe(true)
    expect(isRelayOutstanding(relay(), { reportsOutputEnded: false, sameStart: true })).toBe(true)
    expect(isRelayOutstanding(relay(), { reportsOutputEnded: true, sameStart: false })).toBe(true)
  })

  it('fails closed on unsupported hello, failed connect, or replaced daemon start', async () => {
    const unsupportedHello: RelayListClient = {
      protocolVersion: 67,
      isConnected: () => true,
      getDaemonIdentity: () => ({
        pid: 1,
        protocolVersion: 67,
        launchNonce: 'n-1',
        providerRelay: false
      }),
      ensureConnectedWithin: async () => {},
      list: async () => ({ relays: [], daemonInstance: 'n-1', reportsOutputEnded: true }),
      newer: false
    }
    expect(await listRelaysByStart({ getClients: async () => [unsupportedHello] })).toBeNull()

    // Daemon replaced mid-listing (daemonInstance !== launchNonce).
    const replaced: RelayListClient = {
      protocolVersion: 67,
      isConnected: () => true,
      getDaemonIdentity: () => ({
        pid: 1,
        protocolVersion: 67,
        launchNonce: 'n-1',
        providerRelay: true
      }),
      ensureConnectedWithin: async () => {},
      list: async () => ({ relays: [], daemonInstance: 'n-2', reportsOutputEnded: true }),
      newer: false
    }
    expect(await listRelaysByStart({ getClients: async () => [replaced] })).toBeNull()
  })

  it('reclaims only genuinely finished relays with PR 8 close proof and never drops newer relays', async () => {
    expect(isExplicitRelayCloseProof({ closed: true })).toBe(true)
    expect(isExplicitRelayCloseProof({ closed: false })).toBe(false)
    expect(isExplicitRelayCloseProof({})).toBe(false)

    // Never drops a newer daemon's relay or reclaims anything while a newer relay exists.
    const current = makeStart({ relays: [relay({ relayId: 'r-finished' })] })
    const newer = makeStart({
      protocolVersion: 69,
      daemonInstance: 'start-69',
      newer: true,
      relays: [relay({ relayId: 'r-newer' })]
    })
    const withNewer = await closeFinishedRelays([], async () => [current, newer])
    expect(withNewer).toEqual({ closed: 0, unproven: 0, skipped: true })
    expect(current.close).not.toHaveBeenCalled()
    expect(newer.close).not.toHaveBeenCalled()

    // Reclaims finished records and distinguishes explicit `{ closed: true }` from pre-proof `{}`.
    const proven = makeStart({
      relays: [relay({ relayId: 'r-a' }), relay({ relayId: 'r-b' })],
      close: vi.fn().mockResolvedValueOnce({ closed: true }).mockResolvedValueOnce({})
    })
    const reclaimed = await closeFinishedRelays([], async () => [proven])
    expect(reclaimed).toEqual({ closed: 1, unproven: 1, skipped: false })
  })

  it('reclaims finished relays before rechecking atomic idle retirement', async () => {
    const order: string[] = []
    const outcome = await retireOrcadDaemonIfIdle({
      closeFinished: async () => {
        order.push('closeFinished')
      },
      request: async () => {
        order.push('request')
        return { state: 'retiring' }
      },
      releaseFence: vi.fn(),
      countLiveSessions: async () => 0,
      timeoutMs: 1_000
    })

    expect(order).toEqual(['closeFinished', 'request'])
    expect(outcome).toEqual({ retirement: 'retired', liveSessions: 0, reason: null })
  })

  it('keeps exited-but-draining relays busy and reclaims them via ProviderRelayHost once stdout ends', async () => {
    const runtimeDir = await mkdtemp(join(tmpdir(), 'orca-pr9-relay-host-'))
    tempDirs.push(runtimeDir)
    const stdout = new PassThrough()
    const child = Object.assign(new EventEmitter(), {
      pid: 42_420,
      stdin: new PassThrough(),
      stdout,
      stderr: new PassThrough(),
      ready: Promise.resolve()
    })
    const exitListeners: ((exit: {
      code: number | null
      signal: NodeJS.Signals | null
    }) => void)[] = []
    let exited = false
    const managed = {
      child,
      supervised: false,
      processless: false,
      get rootVerdict() {
        return exited ? 'exited' : 'live'
      },
      get rootExitObserved() {
        return exited
      },
      get lastCloseResult() {
        return exited ? { root: 'exited', tree: 'exited' } : null
      },
      get exitStatus() {
        return exited ? { code: 0, signal: null } : null
      },
      exitPromise: Promise.resolve(),
      executableMissing: false,
      spawnAbsence: null,
      stderrTail: () => '',
      onExit: (
        listener: (exit: { code: number | null; signal: NodeJS.Signals | null }) => void
      ) => {
        exitListeners.push(listener)
      },
      terminateTree: async () => ({ root: 'exited', tree: 'exited' }),
      close: async () => ({ root: 'exited', tree: 'exited' })
    } as unknown as ManagedProviderProcess

    const host = new ProviderRelayHost({
      runtimeDir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      daemonInstance: 'real-start-1',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: runtimeDir,
        spawn: () => managed,
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'exited',
          treeVerdict: 'exited',
          forcedReapAttempted: false
        })
      })
    })
    try {
      const socket = {} as Socket
      const client = {
        clientId: 'c-1',
        authenticatedPairEstablished: true,
        controlSocket: socket
      } as ConnectedDaemonClient
      const spawned = await host.spawn(
        {
          command: '/usr/bin/codex',
          args: ['app-server'],
          cwd: runtimeDir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec'
        },
        'chat-real-1',
        undefined,
        'codex'
      )
      expect('relayId' in spawned).toBe(true)

      const listClient: RelayListClient = {
        protocolVersion: 67,
        isConnected: () => true,
        getDaemonIdentity: () => ({
          pid: process.pid,
          protocolVersion: 67,
          launchNonce: 'real-start-1',
          providerRelay: true
        }),
        ensureConnectedWithin: async () => {},
        list: async () =>
          (await answerProviderRelayRequest(
            { id: 'list-1', type: 'relayList' },
            client,
            socket,
            host
          )) as ProviderRelayListResult,
        close: async (relayId) =>
          await answerProviderRelayRequest(
            { id: 'close-1', type: 'relayClose', payload: { relayId } },
            client,
            socket,
            host
          ),
        newer: false
      }

      // Root exits while stdout is still open (draining): must stay busy and NOT be reclaimed.
      exited = true
      for (const listener of exitListeners) {
        listener({ code: 0, signal: null })
      }
      const whileDraining = await listRelaysByStart({ getClients: async () => [listClient] })
      expect(whileDraining?.[0].reportsOutputEnded).toBe(true)
      expect(whileDraining?.[0].relays[0].outputEnded).toBeUndefined()
      expect(
        await closeFinishedRelays(
          [{ protocolVersion: 67, daemonInstance: 'real-start-1', liveRelays: 1 }],
          async () => whileDraining
        )
      ).toEqual({ closed: 0, unproven: 0, skipped: true })
      expect(host.liveCount).toBe(1)

      // Once stdout ends, outputEnded becomes true and reclaim succeeds with `{ closed: true }`.
      stdout.end()
      await new Promise((resolve) => setTimeout(resolve, 20))
      const afterDrain = await listRelaysByStart({ getClients: async () => [listClient] })
      expect(afterDrain?.[0].relays[0].outputEnded).toBe(true)
      const reclaimed = await closeFinishedRelays(
        [{ protocolVersion: 67, daemonInstance: 'real-start-1', liveRelays: 1 }],
        async () => afterDrain
      )
      expect(reclaimed).toEqual({ closed: 1, unproven: 0, skipped: false })
      expect(host.liveCount).toBe(0)
      expect(host.idle()).toBe(true)
    } finally {
      await host.dispose()
    }
  })
})
