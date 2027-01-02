import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import type { ProviderRelayListResult } from '../daemon/protocol/daemon-provider-relay-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'

const AGENT = 'codex-liveness-test'
const PROVIDER = 'codex'

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await once(child, 'exit')
  return child.pid!
}

type FakeDaemonOptions = {
  instance: string
  startedAtMs: number
  onRelayList: (payload?: {
    relayIds?: string[]
    chatKeys?: string[]
  }) => Promise<ProviderRelayListResult> | ProviderRelayListResult
  onRelayClose?: (payload?: {
    relayId?: string
  }) => Promise<Record<string, unknown>> | Record<string, unknown>
}

function makeFakeClient(options: FakeDaemonOptions): DaemonClient {
  const raw = {
    protocolVersion: PROTOCOL_VERSION,
    isConnected: () => true,
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true as const,
      providerRelayKeep: true as const,
      pid: process.pid,
      startedAtMs: options.startedAtMs,
      launchNonce: options.instance
    }),
    onEvent: () => () => {},
    onConnectionClosed: () => () => {},
    connectedListeners: new DaemonClientListeners<() => void>(),
    request: async (
      type: string,
      payload?: { relayIds?: string[]; chatKeys?: string[]; relayId?: string }
    ) => {
      if (type === 'relayList') {
        return await options.onRelayList(payload)
      }
      if (type === 'relayClose') {
        return options.onRelayClose ? await options.onRelayClose(payload) : { closed: true }
      }
      return {}
    },
    disconnect: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: complete DaemonClient test stub for provider-relay liveness and listing.
  return raw as unknown as DaemonClient
}

describe('targeted provider relay liveness lookup', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('explains a denied Windows pipe without allowing a second agent or carrying the advice into a retry', async () => {
    const relays = await import('./app-provider-relays')
    const { pooledRelayRunGate } = await import('./provider-relay-pooled-runs')
    const { forgetProviderRelayRunVerdict } = await import('./provider-relay-run-verdicts')
    const sessionId = 'chat-denied-pipe'
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const daemon = { instance: 'denied-daemon', pid: process.pid, startedAtMs }
    const record = {
      sessionId,
      provider: PROVIDER,
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
      lastRunPlacement: {
        fence: 1,
        kind: 'relayed',
        daemon,
        relayId: 'denied-pipe',
        workload: 'live-server',
        agent: {
          hostId: LOCAL_EXECUTION_HOST_ID,
          pid: process.pid,
          processStartTimeMs: startedAtMs,
          spawnToken: 'live'
        }
      }
    }
    let denied = true
    relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
    relays.installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: '1.4.329',
      idleStopMs: () => null,
      windowsAccessDenied: async (owner) => denied && owner.instance === daemon.instance
    })
    relays.installProviderRelayRunGate(() =>
      relays.providerRelayRunLiveness(record, { fresh: true })
    )
    try {
      await expect(pooledRelayRunGate(sessionId)).rejects.toMatchObject({
        code: 'windows-access-denied',
        providerDiagnostic: {
          audience: 'person',
          text: expect.stringContaining('Windows denied access')
        }
      })
      denied = false
      await expect(pooledRelayRunGate(sessionId)).rejects.toMatchObject({ code: 'unreachable' })
    } finally {
      relays.installProviderRelayRunGate(null)
      forgetProviderRelayRunVerdict(sessionId)
      relays.installProviderRelayRoute(null)
    }
  })

  it('settles a pooled run with an unanswered daemon only when the shared server is proven gone by pid/start time, never via spawn token or under requireTreeCloseProof', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const absentPid = await deadPid()
    const instance = 'daemon-pooled-unanswered'
    const readSpawnToken = vi.fn(async () => 'other-chat-spawn-token')

    vi.resetModules()
    vi.doMock('../runtime/agent-session/ownership/agent-session-spawn-token-readback', () => ({
      readEchoedAgentSessionSpawnToken: readSpawnToken
    }))
    try {
      const relays = await import('./app-provider-relays')
      const ownership = await import('./provider-relay-ownership')
      relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
      const client = makeFakeClient({
        instance,
        startedAtMs,
        onRelayList: () => {
          throw new Error('daemon unanswered')
        }
      })
      relays.installProviderRelayRoute({
        current: async () => client,
        all: async () => [client],
        appVersion: '1.4.290',
        idleStopMs: () => null
      })

      const pooledRecord = (
        chatKey: string,
        relayId: string,
        agent: { pid: number; processStartTimeMs: number | null; spawnToken?: string }
      ) => ({
        sessionId: chatKey,
        provider: PROVIDER,
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 1,
          kind: 'relayed' as const,
          daemon: { instance, pid: process.pid, startedAtMs },
          relayId,
          workload: `lease-${chatKey}`,
          agent: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            pid: agent.pid,
            processStartTimeMs: agent.processStartTimeMs,
            spawnToken: agent.spawnToken ?? 'chat-own-spawn-token'
          }
        }
      })

      const stopTracking = ownership.trackManagedProviderRelayOwnership()
      try {
        // 1. Dead shared server pid -> gone, settling observation-only retention.
        const deadServer = pooledRecord('chat-dead-server', 'r-dead', {
          pid: absentPid,
          processStartTimeMs: startedAtMs
        })
        expect(await relays.providerRelayRunLiveness(deadServer, { fresh: true })).toBe('gone')
        expect(ownership.providerRelayStartsCovered(new Set())).toBe(true)

        // 2. Chat delete (requireTreeCloseProof) still requires the live daemon proven gone.
        expect(
          await relays.providerRelayRunLiveness(deadServer, {
            fresh: true,
            requireTreeCloseProof: true
          })
        ).toBe('unknown')

        // 3. Live shared server stays unknown even when spawn token would mismatch on Linux.
        const liveServer = pooledRecord('chat-live-server', 'r-live', {
          pid: process.pid,
          processStartTimeMs: startedAtMs,
          spawnToken: 'chat-own-spawn-token'
        })
        expect(await relays.providerRelayRunLiveness(liveServer, { fresh: true })).toBe('unknown')
        expect(readSpawnToken).not.toHaveBeenCalled()

        // 4. Live pid with no start time recorded stays indeterminate -> unknown.
        const noStartTime = pooledRecord('chat-no-start', 'r-no-start', {
          pid: process.pid,
          processStartTimeMs: null
        })
        expect(await relays.providerRelayRunLiveness(noStartTime, { fresh: true })).toBe('unknown')

        // 5. Reused pid (mismatched start time) proves the original shared server gone.
        const reusedPid = pooledRecord('chat-reused-pid', 'r-reused', {
          pid: process.pid,
          processStartTimeMs: startedAtMs - 60_000
        })
        expect(await relays.providerRelayRunLiveness(reusedPid, { fresh: true })).toBe('gone')

        // 6. Dead daemon + live shared server with mismatched Linux spawn token stays unknown
        //    (both with and without requireTreeCloseProof) and never reads spawnToken.
        const deadDaemonLiveServer = {
          ...pooledRecord('chat-dead-daemon-live-server', 'r-dead-daemon-live-server', {
            pid: process.pid,
            processStartTimeMs: startedAtMs,
            spawnToken: 'chat-own-spawn-token'
          }),
          lastRunPlacement: {
            fence: 1,
            kind: 'relayed' as const,
            daemon: { instance: 'daemon-pooled-dead', pid: absentPid, startedAtMs },
            relayId: 'r-dead-daemon-live-server',
            workload: 'lease-chat-dead-daemon-live-server',
            agent: {
              hostId: LOCAL_EXECUTION_HOST_ID,
              pid: process.pid,
              processStartTimeMs: startedAtMs,
              spawnToken: 'chat-own-spawn-token'
            }
          }
        }
        expect(await relays.providerRelayRunLiveness(deadDaemonLiveServer, { fresh: true })).toBe(
          'unknown'
        )
        expect(
          await relays.providerRelayRunLiveness(deadDaemonLiveServer, {
            fresh: true,
            requireTreeCloseProof: true
          })
        ).toBe('unknown')
        expect(readSpawnToken).not.toHaveBeenCalled()
      } finally {
        stopTracking()
      }
    } finally {
      vi.doUnmock('../runtime/agent-session/ownership/agent-session-spawn-token-readback')
    }
  })
})
