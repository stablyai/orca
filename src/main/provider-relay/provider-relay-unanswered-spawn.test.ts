import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  DaemonConnectionLostError,
  DaemonProtocolError,
  DaemonRequestTimeoutError
} from '../daemon/protocol/daemon-errors'
import {
  installProviderRelayRoute,
  KeptProviderRelayUnreachableError,
  launchRelayedProviderProcess,
  type ProviderRelayLaunch
} from './app-provider-relays'

const NOW = 1_700_000_000_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
  installProviderRelayRoute(null)
})

it('refuses reattach-only launches after an unanswered spawn and closes unclaimed orphans on capable daemons', async () => {
  const chatKey = 'unanswered-spawn-chat'
  const launch = { command: 'agent', args: [], cwd: '/tmp' }
  const markers = { agent: 'test-agent', markers: [] }
  const closed: unknown[] = []
  let listOrphan = false
  let orphanLive = true
  const fakeClient = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true,
      providerRelayUnclaimedClose: true,
      pid: 1,
      launchNonce: 'daemon-1'
    }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: unknown) => {
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        throw new DaemonRequestTimeoutError('relaySpawn timed out')
      }
      if (type === 'relayList') {
        if (!listOrphan) {
          throw new DaemonConnectionLostError('Connection closed')
        }
        return {
          daemonInstance: 'daemon-1',
          relays: orphanLive
            ? [
                {
                  relayId: 'orphan-1',
                  chatKey,
                  agent: markers.agent,
                  pid: 42,
                  spawnedAtMs: NOW,
                  attached: false,
                  exit: null,
                  nextSeq: 0,
                  ackedSeq: 0,
                  pendingCount: 0
                }
              ]
            : []
        }
      }
      if (type === 'relayClose') {
        closed.push(payload)
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path calls only these members
  const client = fakeClient as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })

  const run = (only?: 'reattach') =>
    launchRelayedProviderProcess(launch, { chatKey, markers, ...(only ? { only } : {}) })

  // A spawn whose reply is lost puts the chat into the unanswered-spawn window.
  await expect(run()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  // A reattach-only retry must not return null (which lets callers fall back to a second local start).
  listOrphan = true
  await expect(run('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  await new Promise((resolve) => setImmediate(resolve))
  expect(closed).toEqual([{ relayId: 'orphan-1', unclaimed: true }])

  // Even past the 2-minute window, the hold must NOT expire while the observed orphan is still live.
  vi.setSystemTime(NOW + 5 * 60_000)
  await expect(run('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)

  // Once the daemon proves the orphan is gone, the hold clears cleanly.
  orphanLive = false
  await expect(run('reattach')).resolves.toBeNull()
})

it('never sends an unguarded relayClose to an older daemon lacking providerRelayUnclaimedClose', async () => {
  const chatKey = 'older-daemon-unclaimed-chat'
  const launch = { command: 'agent', args: [], cwd: '/tmp' }
  const markers = { agent: 'test-agent', markers: [] }
  const closed: unknown[] = []
  let orphanLive = true
  const fakeClient = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true,
      pid: 1,
      launchNonce: 'daemon-old-67'
    }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: unknown) => {
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        throw new DaemonRequestTimeoutError('relaySpawn timed out')
      }
      if (type === 'relayList') {
        return {
          daemonInstance: 'daemon-old-67',
          relays: orphanLive
            ? [
                {
                  relayId: 'old-daemon-orphan',
                  chatKey,
                  agent: markers.agent,
                  pid: 43,
                  spawnedAtMs: NOW,
                  attached: false,
                  exit: null,
                  nextSeq: 0,
                  ackedSeq: 0,
                  pendingCount: 0
                }
              ]
            : []
        }
      }
      if (type === 'relayClose') {
        closed.push(payload)
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path calls only these members
  const client = fakeClient as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })

  const run = (only?: 'reattach') =>
    launchRelayedProviderProcess(launch, { chatKey, markers, ...(only ? { only } : {}) })

  await expect(run()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  await new Promise((resolve) => setImmediate(resolve))
  expect(closed).toEqual([])

  // Past the 2-minute window, still held while live, still no unguarded close sent.
  vi.setSystemTime(NOW + 5 * 60_000)
  await expect(run('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  await new Promise((resolve) => setImmediate(resolve))
  expect(closed).toEqual([])

  orphanLive = false
  await expect(run('reattach')).resolves.toBeNull()
})

it('reads relay.keep after await relay.beforeSpawn so updated launchNote reaches relaySpawn', async () => {
  const chatKey = 'before-spawn-keep-note-chat'
  const launch = { command: 'agent', args: [], cwd: '/tmp' }
  const markers = { agent: 'test-agent', markers: [] }
  let seenKeepNote: string | undefined
  const fakeClient = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true,
      providerRelayKeep: true,
      pid: 1,
      launchNonce: 'daemon-keep-1'
    }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: { keep?: { note?: string } }) => {
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        seenKeepNote = payload?.keep?.note
        return { refused: 'unavailable' }
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path calls only these members
  const client = fakeClient as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })

  const relay: ProviderRelayLaunch = {
    chatKey,
    markers,
    keep: { answers: [], lines: [], outstanding: [], note: 'stale-account' },
    beforeSpawn: async () => {
      relay.keep = { answers: [], lines: [], outstanding: [], note: 'updated-account' }
    }
  }
  await expect(launchRelayedProviderProcess(launch, relay)).resolves.toBeNull()
  expect(seenKeepNote).toBe('updated-account')
})

it('binds unanswered-spawn settlement to daemon generation and spawn attempt time', async () => {
  const chatKey = 'unanswered-spawn-generation-chat'
  const launch = { command: 'agent', args: [], cwd: '/tmp' }
  const markers = { agent: 'test-agent', markers: [] }
  const closed: unknown[] = []
  let daemonInstance = 'daemon-gen-1'
  let relaysToList: unknown[] = []
  let failList = true
  const fakeClient = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true,
      providerRelayUnclaimedClose: true,
      pid: 1,
      launchNonce: daemonInstance
    }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: unknown) => {
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        throw new DaemonRequestTimeoutError('relaySpawn timed out')
      }
      if (type === 'relayList') {
        if (failList) {
          throw new DaemonConnectionLostError('Connection closed')
        }
        return { daemonInstance, relays: relaysToList }
      }
      if (type === 'relayClose') {
        closed.push(payload)
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path calls only these members
  const client = fakeClient as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })

  const run = (only?: 'reattach') =>
    launchRelayedProviderProcess(launch, { chatKey, markers, ...(only ? { only } : {}) })

  const beforeAttemptMs = NOW - 10_000
  await expect(run()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)

  // A different daemon generation must not have its relays closed for the earlier daemon's spawn.
  failList = false
  daemonInstance = 'daemon-gen-2'
  relaysToList = [
    {
      relayId: 'other-gen-relay',
      chatKey,
      agent: markers.agent,
      pid: 55,
      spawnedAtMs: NOW,
      attached: false,
      exit: null,
      nextSeq: 0,
      ackedSeq: 0,
      pendingCount: 0
    }
  ]
  await expect(run('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  await new Promise((resolve) => setImmediate(resolve))
  expect(closed).toEqual([])

  // Back on the original daemon generation: an older same-chat relay is spared; only the new orphan closes.
  daemonInstance = 'daemon-gen-1'
  relaysToList = [
    {
      relayId: 'prior-kept-relay',
      chatKey,
      agent: markers.agent,
      pid: 40,
      spawnedAtMs: beforeAttemptMs,
      attached: false,
      exit: null,
      nextSeq: 1,
      ackedSeq: 0,
      pendingCount: 0
    },
    {
      relayId: 'new-orphan-relay',
      chatKey,
      agent: markers.agent,
      pid: 41,
      spawnedAtMs: NOW,
      attached: false,
      exit: null,
      nextSeq: 0,
      ackedSeq: 0,
      pendingCount: 0
    }
  ]
  await expect(run('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  await new Promise((resolve) => setImmediate(resolve))
  expect(closed).toEqual([{ relayId: 'new-orphan-relay', unclaimed: true }])
})

it('refuses launch instead of returning null when initial attach fails after relaySpawn', async () => {
  const chatKey = 'failed-initial-attach-chat'
  const launch = { command: 'agent', args: [], cwd: '/tmp' }
  const markers = { agent: 'test-agent', markers: [] }
  const closed: unknown[] = []
  let failClose = true
  let relayLive = true
  const fakeClient = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({ providerRelay: true, pid: 1, launchNonce: 'daemon-attach-1' }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: unknown) => {
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        return { relayId: 'spawned-unattached-1', pid: 77, daemonInstance: 'daemon-attach-1' }
      }
      if (type === 'relayAttach') {
        throw new DaemonConnectionLostError('Stream dropped')
      }
      if (type === 'relayClose') {
        if (failClose) {
          throw new DaemonConnectionLostError('Connection closed')
        }
        closed.push(payload)
        return {}
      }
      if (type === 'relayList') {
        return {
          daemonInstance: 'daemon-attach-1',
          relays: relayLive
            ? [
                {
                  relayId: 'spawned-unattached-1',
                  chatKey,
                  agent: markers.agent,
                  pid: 77,
                  spawnedAtMs: NOW,
                  attached: false,
                  exit: null,
                  nextSeq: 0,
                  ackedSeq: 0,
                  pendingCount: 0
                }
              ]
            : []
        }
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path calls only these members
  const client = fakeClient as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })

  // Failed initial attach must refuse (never return null for a direct fallback).
  await expect(launchRelayedProviderProcess(launch, { chatKey, markers })).rejects.toBeInstanceOf(
    KeptProviderRelayUnreachableError
  )

  // Even past the 2-minute unanswered-spawn window, a known relay stays held while still live.
  vi.setSystemTime(NOW + 5 * 60_000)
  failClose = false
  await expect(
    launchRelayedProviderProcess(launch, { chatKey, markers, only: 'reattach' })
  ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  await new Promise((resolve) => setImmediate(resolve))
  expect(closed).toEqual([{ relayId: 'spawned-unattached-1' }])

  // Once the daemon proves the known relay is gone, the hold clears cleanly.
  relayLive = false
  await expect(
    launchRelayedProviderProcess(launch, { chatKey, markers, only: 'reattach' })
  ).resolves.toBeNull()
})

it('holds after close resolves while live and clears after daemon replacement once gone', async () => {
  const chatKey = 'failed-attach-close-live-and-replace-chat'
  const launch = { command: 'agent', args: [], cwd: '/tmp' }
  const markers = { agent: 'test-agent', markers: [] }
  let daemonInstance = 'daemon-old-1'
  let daemonPid = 999_999_991
  const fakeClient = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true,
      pid: daemonPid,
      startedAtMs: NOW,
      launchNonce: daemonInstance
    }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string) => {
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        return { relayId: 'still-live-1', pid: 999_999_992, daemonInstance }
      }
      if (type === 'relayAttach') {
        throw new DaemonConnectionLostError('Stream dropped')
      }
      if (type === 'relayClose') {
        // Resolves even though the child did not exit yet (e.g. root: 'live').
        return {}
      }
      if (type === 'relayList') {
        return {
          daemonInstance,
          relays: [
            {
              relayId: 'still-live-1',
              chatKey,
              agent: markers.agent,
              pid: 999_999_992,
              spawnedAtMs: NOW,
              attached: false,
              exit: null,
              nextSeq: 0,
              ackedSeq: 0,
              pendingCount: 0
            }
          ]
        }
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path calls only these members
  const client = fakeClient as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })

  await expect(launchRelayedProviderProcess(launch, { chatKey, markers })).rejects.toBeInstanceOf(
    KeptProviderRelayUnreachableError
  )
  // Close resolved, but the daemon still lists the relay live: retry must still refuse.
  await expect(
    launchRelayedProviderProcess(launch, { chatKey, markers, only: 'reattach' })
  ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)

  // Original daemon is replaced by a new generation, and both old PIDs are gone: hold clears.
  daemonInstance = 'daemon-new-2'
  daemonPid = 999_999_993
  await expect(
    launchRelayedProviderProcess(launch, { chatKey, markers, only: 'reattach' })
  ).resolves.toBeNull()
})

it('returns null for direct-launch fallback on a pre-spawn DaemonProtocolError', async () => {
  const chatKey = 'pre-spawn-protocol-error-chat'
  const launch = { command: 'agent', args: [], cwd: '/tmp' }
  const markers = { agent: 'claude', markers: [] }
  const fakeClient = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true,
      pid: 1,
      launchNonce: 'daemon-proto-err'
    }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string) => {
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        throw new DaemonProtocolError('Refusing to use provider relay directory with mode 0755')
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path calls only these members
  const client = fakeClient as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })

  await expect(launchRelayedProviderProcess(launch, { chatKey, markers })).resolves.toBeNull()
  // No unanswered-spawn hold was recorded, so a follow-up check also returns null cleanly.
  await expect(
    launchRelayedProviderProcess(launch, { chatKey, markers, only: 'reattach' })
  ).resolves.toBeNull()
})
