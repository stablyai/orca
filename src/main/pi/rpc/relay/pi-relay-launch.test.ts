import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { ProviderRelayAttachResult } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import type {
  ProviderRelayChannel,
  ProviderRelaySink
} from '../../../provider-relay/provider-relay-channel'
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import { relayedManagedProcess } from '../../../provider-relay/relayed-managed-process'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import type { StructuredAgentSessionLifecycleEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  reclaimAbandonedProbeFolders,
  trackPiProbeFolder
} from '../background-work/rpc-background-work-bridge'
import { PI_BACKGROUND_WORK_DIR_ENV } from '../background-work/rpc-background-work-bridge-source'
import type { PiRpcResolvedLaunch } from '../launch/rpc-launch-resolution'
import { PiRpcSession } from '../rpc-session'
import {
  isOwnPiReply,
  launchRelayedPiAgent,
  parsePiLaunchNote,
  piLaunchKey,
  type PiRelayedProcess
} from './pi-relay-launch'
import { piSessionKeptOutgrown } from './pi-relay-reattach'

const FILE = join(tmpdir(), 'pi-relay-test-session.jsonl')
const idOf = (sessionId: string) => ({
  sessionId,
  workspaceId: 'ws-1',
  hostId: 'local',
  agent: 'pi' as const,
  providerHandle: null
})
const prevLink = {
  linkId: 'p1',
  handle: { transport: 'jsonl-rpc' as const, agent: 'pi' as const, nativeId: FILE },
  origin: 'created' as const,
  mintedAtFence: 1,
  observedAt: 100
}
const launchOf = (over: Partial<PiRpcResolvedLaunch> = {}): PiRpcResolvedLaunch => ({
  command: 'pi',
  cwd: tmpdir(),
  fullAccess: true,
  previous: prevLink,
  sessionFile: FILE,
  ...over
})
const attachOf = (over: Partial<ProviderRelayAttachResult> = {}): ProviderRelayAttachResult => ({
  replayThroughSeq: 0,
  pending: [],
  maxClientRequestId: null,
  initializeResultSent: false,
  stderrTail: '',
  exit: null,
  ...over
})
const stateReply = (id: string, isStreaming: boolean) =>
  JSON.stringify({
    id,
    type: 'response',
    command: 'get_state',
    success: true,
    data: { sessionFile: FILE, isStreaming, isCompacting: false, pendingMessageCount: 0 }
  })

function makeReattached(
  id: string,
  opts: {
    attach: (sink: ProviderRelaySink) => ProviderRelayAttachResult
    onWrite?: (data: string, sink: ProviderRelaySink) => void
    freshOwed?: boolean
    agentExited?: boolean
    onLifecycle?: (e: StructuredAgentSessionLifecycleEvent) => void
    isCurrent?: () => boolean
  }
) {
  let bound: ProviderRelaySink | null = null
  let replyPrefix: string | null = null
  const writes: string[] = []
  const transitions: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test channel stub.
  const channel = {
    bind: (_id: string, sink: ProviderRelaySink) => {
      bound = sink
      return () => {}
    },
    attach: async () => opts.attach(bound!),
    write: async (_id: string, data: string) => {
      writes.push(data)
      opts.onWrite?.(data, bound!)
      return {}
    },
    ack: async () => ({}),
    scheduleAck: (run: () => void) => {
      const t = setTimeout(run, 5)
      return () => clearTimeout(t)
    },
    close: async () => {
      bound?.exit({ code: 0, signal: null })
      return {}
    },
    detach: async () => ({})
  } as unknown as ProviderRelayChannel
  const child = new RelayedProviderChild({
    channel,
    relayId: `r-${id}`,
    pid: 4242,
    policy: () => ({ idleStopMs: null, markers: [] }),
    passWhileHeld: (line) => isOwnPiReply(line, replyPrefix)
  })
  const relayed: PiRelayedProcess = {
    managed: relayedManagedProcess(child),
    child,
    reattached: true,
    agentExited: opts.agentExited ?? false,
    probeDirectory: null,
    freshOwed: opts.freshOwed ?? false,
    setReplyPrefix: (p) => {
      replyPrefix = p
    }
  }
  const session = new PiRpcSession(
    {
      identity: idOf(id),
      fence: 2,
      spawnToken: 't',
      events: {
        appendItem: () => {},
        appendTombstone: () => {},
        publish: () => {},
        tryAppendTransition: (t) => {
          transitions.push(t)
          t.onResolved?.([], { outcomes: [] })
          t.onPublished?.()
          return { accepted: true }
        }
      }
    },
    'gen-2',
    { command: 'pi', args: ['--mode', 'rpc'], cwd: tmpdir() },
    {
      logger: recordingStructuredAgentSessionLogger().logger,
      onLifecycle: opts.onLifecycle ?? (() => {}),
      onSettled: () => {},
      keptWork: async () => ({
        turnId: `p:${id}:run%3Agen-1%3A1`,
        turnItemId: 'turn-1',
        userItemId: 'user-1',
        startedAt: 1000
      })
    },
    launchOf(),
    false,
    relayed,
    opts.isCurrent
  )
  return { relayed, session, sink: () => bound!, writes, text: () => JSON.stringify(transitions) }
}

describe('Pi relay launch and reattach invariants', () => {
  afterEach(() => installProviderRelayRoute(null))

  it('gates relay on typed dialogs, rewrites probe dir, and skips kept folders', async () => {
    setAppEnvironment({
      getPath: () => tmpdir(),
      getAppPath: () => process.cwd(),
      getVersion: () => '1.4.292',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    let env: Record<string, string> | undefined
    let note: string | undefined
    const route = (typed: boolean) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test DaemonClient stub.
      const client = {
        isConnected: () => true,
        ensureConnected: async () => {},
        ensureConnectedWithin: async () => true,
        getDaemonIdentity: () => ({
          pid: 8888,
          startedAtMs: 1,
          launchNonce: 'n1',
          providerRelay: true as const,
          providerRelayKeep: true as const,
          ...(typed ? { providerRelayTypedDialogs: true as const } : {})
        }),
        onEvent: () => () => {},
        onConnectionClosed: () => () => {},
        request: async (m: string, p?: Record<string, unknown>) => {
          if (m === 'probeProviderCwd') {
            return { outcome: 'ok' }
          }
          if (m === 'relayList') {
            return { relays: [] }
          }
          if (m === 'relaySpawn') {
            const s = p?.spec
            const k = p?.keep
            if (typeof s === 'object' && s !== null && 'env' in s) {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spec.env is a string map.
              env = s.env as Record<string, string>
            }
            if (typeof k === 'object' && k !== null && 'note' in k && typeof k.note === 'string') {
              note = k.note
            }
            return { relayId: 'r-new', pid: 5555, daemonInstance: 'n1' }
          }
          return m === 'relayAttach' ? attachOf() : {}
        }
      } as unknown as DaemonClient
      installProviderRelayRoute({
        current: async () => client,
        all: async () => [],
        appVersion: '1.4.292',
        idleStopMs: () => null
      })
    }
    const probes = mkdtempSync(join(tmpdir(), 'pi-probes-'))
    const launch = launchOf({
      backgroundWork: { extension: '/ext.ts', directory: join(probes, `${process.pid}-abc123`) }
    })
    const spec = { command: 'pi', args: ['--mode', 'rpc'], cwd: tmpdir(), env: {} }
    try {
      route(false)
      const v70 = await launchRelayedPiAgent(
        { acquire: { identity: idOf('v70') }, abandoned: () => false },
        launch,
        spec
      )
      expect(v70).toBeNull()
      route(true)
      const v72Input = {
        acquire: { identity: idOf('v72') },
        abandoned: () => false,
        managedExtensionsEnabled: true
      }
      const relayed = await launchRelayedPiAgent(v72Input, launch, spec)
      expect(relayed).not.toBeNull()
      expect(env?.[PI_BACKGROUND_WORK_DIR_ENV]).toBe(join(probes, '8888-abc123'))
      expect(parsePiLaunchNote(note)).toEqual({
        key: piLaunchKey(launch, true),
        probeFolder: '8888-abc123'
      })
      mkdirSync(join(probes, '8888-abc123'))
      mkdirSync(join(probes, '99999999-dead'))
      await reclaimAbandonedProbeFolders(probes)
      expect(existsSync(join(probes, '8888-abc123'))).toBe(true)
      expect(existsSync(join(probes, '99999999-dead'))).toBe(false)
      trackPiProbeFolder(relayed?.probeDirectory, false)
      await relayed?.managed.close()
    } finally {
      rmSync(probes, { recursive: true, force: true })
    }
  })

  it('interrupts missed-event idle turn, handles exited relay, and guards stale open', async () => {
    let seq = 0
    const m = makeReattached('miss', {
      attach: () => attachOf(),
      onWrite: (data, sink) => {
        const raw: unknown = JSON.parse(data.trim())
        if (typeof raw === 'object' && raw !== null && 'id' in raw && typeof raw.id === 'string') {
          sink.line('relayData', ++seq, stateReply(raw.id, false))
        }
      }
    })
    await m.relayed.child.start(0)
    await m.session.open(new AbortController().signal)
    expect(m.session.turns.working).toBe(false)
    expect(m.text()).toContain('"state":"interrupted"')
    await m.session.close()

    const lifecycle: StructuredAgentSessionLifecycleEvent[] = []
    const msg = { role: 'assistant', content: [{ type: 'text', text: 'Final' }], timestamp: 99 }
    const e = makeReattached('end', {
      agentExited: true,
      onLifecycle: (ev) => lifecycle.push(ev),
      attach: (sink) => {
        sink.line('relayData', 3, JSON.stringify({ type: 'message_end', message: msg }))
        sink.line('relayData', 4, JSON.stringify({ type: 'agent_end' }))
        sink.exit({ code: 0, signal: null })
        return attachOf({ replayThroughSeq: 4, exit: { code: 0, signal: null } })
      }
    })
    await e.relayed.child.start(2)
    await e.session.open(new AbortController().signal)
    await vi.waitFor(() =>
      expect(lifecycle.some((ev) => ev.type === 'ended' && ev.endedBeforeAcquire)).toBe(true)
    )
    expect(e.writes).toEqual([])
    expect(e.text()).toContain('Final')

    let current = true
    const st = makeReattached('stale', {
      freshOwed: true,
      attach: () => attachOf(),
      isCurrent: () => current
    })
    await st.relayed.child.start(0)
    const opening = st.session.open(new AbortController().signal)
    current = false
    const reqId = `orca-${st.session.connection.requestIdPrefix}-1`
    st.sink().line('relayData', 1, stateReply(reqId, false))
    await expect(opening).rejects.toThrow('Pi closed while starting')
    st.session.openedLink = prevLink
    st.relayed.child.releaseOutput()
    await vi.waitFor(() => expect(st.relayed.child.replayAcked()).toBe(true))
    expect(await piSessionKeptOutgrown(st.session, false, async () => false)).toBe(true)
    await st.session.close()
  })
})
