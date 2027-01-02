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

  it.skipIf(process.platform === 'win32')(
    'recovers dead-daemon orphaned relays, keeps observe read-only, and invalidates pooled proofs',
    async () => {
      const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
      const absentDaemonPid = await deadPid()
      const spawnedPids: (number | undefined)[] = []
      const spawnChild = async () => {
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], {
          detached: true,
          stdio: 'ignore',
          env: { ...process.env, ORCA_AGENT_SESSION_SPAWN_TOKEN: '' }
        })
        await once(child, 'spawn')
        spawnedPids.push(child.pid)
        return child
      }
      const killChild = (pid: number | undefined): void => {
        if (!pid) {
          return
        }
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {
          // Already reaped.
        }
      }

      vi.resetModules()
      try {
        const relays = await import('./app-provider-relays')
        relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
        const client = makeFakeClient({
          instance: 'daemon-other-live',
          startedAtMs,
          onRelayList: () => ({ relays: [] })
        })
        let onRecover: () => Promise<boolean> = async () => false
        const recoverSpy = vi.fn(() => onRecover())
        relays.installProviderRelayRoute({
          current: async () => client,
          all: async () => [client],
          appVersion: '1.4.326',
          idleStopMs: () => null,
          recoverOrphanedRelays: recoverSpy
        })

        const makeRecord = (
          chatKey: string,
          agentPid: number,
          agentStartMs: number,
          options: { daemonPid?: number; workload?: string } = {}
        ) => ({
          sessionId: chatKey,
          provider: PROVIDER,
          location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
          lastRunPlacement: {
            fence: 1,
            kind: 'relayed' as const,
            daemon: {
              instance: options.daemonPid ? 'daemon-live-unreachable' : 'daemon-dead-orphan',
              pid: options.daemonPid ?? absentDaemonPid,
              startedAtMs
            },
            relayId: `r-${chatKey}`,
            ...(options.workload ? { workload: options.workload } : {}),
            agent: {
              hostId: LOCAL_EXECUTION_HOST_ID,
              pid: agentPid,
              processStartTimeMs: agentStartMs,
              spawnToken: 'orphan-test-spawn-token'
            }
          }
        })

        // 1. Dead daemon + live orphan: sweep kills orphan and first check resolves gone.
        const orphan1 = await spawnChild()
        const orphan1Start = (await readProcessStartTimeMs(orphan1.pid!)) ?? startedAtMs
        onRecover = async () => {
          killChild(orphan1.pid)
          await once(orphan1, 'exit')
          return true
        }
        const orphan1Rec = makeRecord('chat-orphan-1', orphan1.pid!, orphan1Start)
        expect(await relays.providerRelayRunLiveness(orphan1Rec, { fresh: true })).toBe('gone')
        expect(recoverSpy).toHaveBeenCalledTimes(1)

        // 2. Cross-process/timeout reap: recover returns false, but PID absence still re-probes.
        const orphan2 = await spawnChild()
        const orphan2Start = (await readProcessStartTimeMs(orphan2.pid!)) ?? startedAtMs
        onRecover = async () => {
          killChild(orphan2.pid)
          await once(orphan2, 'exit')
          return false
        }
        const orphan2Rec = makeRecord('chat-orphan-2', orphan2.pid!, orphan2Start)
        expect(await relays.providerRelayRunLiveness(orphan2Rec, { fresh: true })).toBe('gone')

        // 3. observe: true is read-only, live daemon skips sweep, un-reaped PID stays unknown.
        const liveAgent = await spawnChild()
        const liveStart = (await readProcessStartTimeMs(liveAgent.pid!)) ?? startedAtMs
        recoverSpy.mockClear()
        onRecover = async () => false
        const obsRec = makeRecord('chat-observe-only', liveAgent.pid!, liveStart)
        expect(await relays.providerRelayRunLiveness(obsRec, { fresh: true, observe: true })).toBe(
          'unknown'
        )
        expect(recoverSpy).not.toHaveBeenCalled()
        const liveDaemonRec = makeRecord('chat-live-daemon', liveAgent.pid!, liveStart, {
          daemonPid: process.pid
        })
        expect(await relays.providerRelayRunLiveness(liveDaemonRec, { fresh: true })).toBe(
          'unknown'
        )
        expect(recoverSpy).not.toHaveBeenCalled()
        const unmatchedRec = makeRecord('chat-unmatched-live', liveAgent.pid!, liveStart)
        expect(await relays.providerRelayRunLiveness(unmatchedRec, { fresh: true })).toBe('unknown')
        expect(recoverSpy).toHaveBeenCalledTimes(1)
        killChild(liveAgent.pid)
        await once(liveAgent, 'exit')

        // 4. Pooled server: concurrent chats clear the pre-sweep negative cache and recover.
        const pooledServer = await spawnChild()
        const pooledStart = (await readProcessStartTimeMs(pooledServer.pid!)) ?? startedAtMs
        let sharedSweep: Promise<boolean> | null = null
        onRecover = () => {
          sharedSweep ??= (async () => {
            killChild(pooledServer.pid)
            await once(pooledServer, 'exit')
            return true
          })()
          return sharedSweep
        }
        const pooledA = makeRecord('chat-pooled-a', pooledServer.pid!, pooledStart, {
          workload: 'lease-pooled'
        })
        const pooledB = makeRecord('chat-pooled-b', pooledServer.pid!, pooledStart, {
          workload: 'lease-pooled'
        })
        expect(
          await Promise.all([
            relays.providerRelayRunLiveness(pooledA, { fresh: true }),
            relays.providerRelayRunLiveness(pooledB, { fresh: true })
          ])
        ).toEqual(['gone', 'gone'])
      } finally {
        for (const pid of spawnedPids) {
          killChild(pid)
        }
      }
    }
  )
})
