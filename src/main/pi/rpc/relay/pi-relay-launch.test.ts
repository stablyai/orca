import * as fs from 'node:fs'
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
import { reclaimAbandonedProbeFolders } from '../background-work/rpc-background-work-bridge'
import { PI_BACKGROUND_WORK_DIR_ENV } from '../background-work/rpc-background-work-bridge-source'
import { PiRpcBackgroundWork } from '../background-work/rpc-background-work'
import type { PiRpcResolvedLaunch } from '../launch/rpc-launch-resolution'
import { PiRpcSession } from '../rpc-session'
import * as piRelay from './pi-relay-launch'
import { piRelayAckFloor } from './pi-relay-ack-floor'
import { piSessionKeptOutgrown, piSessionRelayOpenWork } from './pi-relay-reattach'

const FILE = join(tmpdir(), 'pi-relay-test-session.jsonl')
const noop = () => {}
const handle = { transport: 'jsonl-rpc', agent: 'pi', nativeId: FILE } as const
const base = { linkId: 'p1', handle, origin: 'created' as const }
const prevLink = { ...base, mintedAtFence: 1, observedAt: 100 }
const idOf = (sessionId: string) =>
  ({ sessionId, workspaceId: 'ws-1', hostId: 'local', agent: 'pi', providerHandle: null }) as const
const launchOf = (over?: Partial<PiRpcResolvedLaunch>): PiRpcResolvedLaunch => {
  const base = { command: 'pi', cwd: tmpdir(), fullAccess: true, previous: prevLink }
  return { ...base, sessionFile: FILE, ...over }
}
const attachOf = (over?: Partial<ProviderRelayAttachResult>): ProviderRelayAttachResult => {
  const base = { replayThroughSeq: 0, pending: [], maxClientRequestId: null }
  return { ...base, initializeResultSent: false, stderrTail: '', exit: null, ...over }
}
const stateReply = (id: string, isStreaming: boolean) => {
  const data = { sessionFile: FILE, isStreaming, isCompacting: false, pendingMessageCount: 0 }
  return JSON.stringify({ id, type: 'response', command: 'get_state', success: true, data })
}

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
  const acks: [number, number | undefined][] = []
  const transitions: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test channel stub.
  const channel = {
    bind: (_id: string, sink: ProviderRelaySink) => {
      bound = sink
      return noop
    },
    attach: async () => opts.attach(bound!),
    write: async (_id: string, data: string) => {
      writes.push(data)
      opts.onWrite?.(data, bound!)
      return {}
    },
    ack: async (_id: string, seq: number, keepFrom?: number) => {
      acks.push([seq, keepFrom])
      return {}
    },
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
    ackFloor: piRelayAckFloor(),
    passWhileHeld: (line) => piRelay.isOwnPiReply(line, replyPrefix)
  })
  const relayed: piRelay.PiRelayedProcess = {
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
  const events = {
    appendItem: noop,
    appendTombstone: noop,
    publish: noop,
    tryAppendTransition: (t: {
      onResolved?: (a: [], b: { outcomes: [] }) => void
      onPublished?: () => void
    }) => {
      transitions.push(t)
      t.onResolved?.([], { outcomes: [] })
      t.onPublished?.()
      return { accepted: true as const }
    }
  }
  const turnId = `p:${id}:run%3Agen-1%3A1`
  const keptWork = async () => ({ turnId, turnItemId: 't1', userItemId: 'u1', startedAt: 1 })
  const logger = recordingStructuredAgentSessionLogger().logger
  const session = new PiRpcSession(
    { identity: idOf(id), fence: 2, spawnToken: 't', events },
    'gen-2',
    { command: 'pi', args: ['--mode', 'rpc'], cwd: tmpdir() },
    { logger, onLifecycle: opts.onLifecycle ?? noop, onSettled: noop, keptWork },
    launchOf(),
    false,
    relayed,
    opts.isCurrent
  )
  const text = () => JSON.stringify(transitions)
  return { relayed, session, sink: () => bound!, writes, acks, transitions, text }
}

describe('Pi relay launch and reattach invariants', () => {
  afterEach(() => installProviderRelayRoute(null))

  it('gates relay on typed dialogs, rewrites probe dir, and restores kept bridge', async () => {
    const env = { getPath: () => tmpdir(), getAppPath: () => process.cwd() }
    const app = { getVersion: () => '1.4.292', isPackaged: () => false, onWillQuit: noop }
    setAppEnvironment({ ...env, ...app, exit: noop, getAppMetrics: () => [] })
    let spawned: Record<string, unknown> | undefined
    const route = (typed: boolean) => {
      let onEv: ((raw: unknown) => void) | undefined
      const base = { pid: 8888, startedAtMs: 1, launchNonce: 'n1', providerRelay: true as const }
      const id = {
        ...base,
        providerRelayKeep: true as const,
        ...(typed ? { providerRelayTypedDialogs: true as const } : {})
      }
      const replies: Record<string, unknown> = {
        probeProviderCwd: { outcome: 'ok' },
        relayList: { relays: [] },
        relayAttach: attachOf()
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test DaemonClient stub.
      const client = {
        isConnected: () => true,
        ensureConnected: async () => {},
        ensureConnectedWithin: async () => true,
        getDaemonIdentity: () => id,
        onEvent: (fn: (raw: unknown) => void) => ((onEv = fn), noop),
        onConnectionClosed: () => noop,
        request: async (m: string, p?: Record<string, unknown>) => {
          if (m === 'relayClose') {
            const payload = { code: 0, signal: null }
            onEv?.({ type: 'event', event: 'relayExit', sessionId: 'r-new', payload })
            return {}
          }
          if (m === 'relaySpawn') {
            spawned = p
            return { relayId: 'r-new', pid: 5555, daemonInstance: 'n1' }
          }
          return replies[m] ?? {}
        }
      } as unknown as DaemonClient
      const routeOpts = { current: async () => client, all: async () => [], appVersion: '1.4.292' }
      installProviderRelayRoute({ ...routeOpts, idleStopMs: () => null })
    }
    const probes = fs.mkdtempSync(join(tmpdir(), 'pi-probes-'))
    const bg = { extension: '/ext.ts', directory: join(probes, `${process.pid}-abc123`) }
    const launch = launchOf({ backgroundWork: bg })
    const spec = { command: 'pi', args: ['--mode', 'rpc'], cwd: tmpdir(), env: {} }
    const run = (id: string, managedExtensionsEnabled?: boolean) =>
      piRelay.launchRelayedPiAgent(
        { acquire: { identity: idOf(id) }, abandoned: () => false, managedExtensionsEnabled },
        launch,
        spec
      )
    route(false)
    expect(await run('v70')).toBeNull()
    route(true)
    const relayed = await run('v72', true)
    expect(relayed).not.toBeNull()
    const dumped = JSON.stringify(spawned)
    const keptDir = join(probes, '8888-abc123')
    const deadDir = join(probes, '99999999-dead')
    expect(dumped).toContain(JSON.stringify(keptDir))
    expect(dumped).toContain(PI_BACKGROUND_WORK_DIR_ENV)
    expect(piRelay.parsePiLaunchNote(dumped.match(/"note":"([^"]+)"/)?.[1])).toEqual({
      key: piRelay.piLaunchKey(launch, true),
      probeFolder: '8888-abc123'
    })
    fs.mkdirSync(keptDir)
    fs.mkdirSync(deadDir)
    await reclaimAbandonedProbeFolders(probes)
    expect([fs.existsSync(keptDir), fs.existsSync(deadDir)]).toEqual([true, false])
    const bw = new PiRpcBackgroundWork(keptDir)
    const mk = (statusText: string) => ({
      type: 'extension_ui_request' as const,
      method: 'setStatus',
      statusKey: 'orca-background-work',
      statusText
    })
    bw.receive(mk('answer:inst-1:old-nonce:idle'))
    const probe = bw.confirmIdle()
    await vi.waitFor(() => expect(fs.readdirSync(keptDir).length).toBeGreaterThan(0))
    bw.receive(mk(`answer:inst-1:${fs.readdirSync(keptDir)[0]!.split('.')[1]!}:idle`))
    expect(await probe).toBe('idle')
    bw.end()
    await piRelay.releaseUnusedPiRelay({ ...relayed!, reattached: true })
    expect(fs.existsSync(keptDir)).toBe(false)
    fs.rmSync(probes, { recursive: true, force: true })
  })

  it('interrupts missed-event turn, settles exited relay, and guards stale open', async () => {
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

    const runEnded = async (id: string, frames: unknown[], signal: string | null) => {
      const evs: StructuredAgentSessionLifecycleEvent[] = []
      const exit = { code: signal ? null : 0, signal }
      const r = makeReattached(id, {
        agentExited: true,
        onLifecycle: (ev) => evs.push(ev),
        attach: (sink) => {
          frames.forEach((f, i) => sink.line('relayData', i + 3, JSON.stringify(f)))
          sink.exit(exit)
          return attachOf({ replayThroughSeq: frames.length + 2, exit })
        }
      })
      await r.relayed.child.start(2)
      await r.session.open(new AbortController().signal)
      await vi.waitFor(() =>
        expect(evs.some((ev) => ev.type === 'ended' && ev.endedBeforeAcquire)).toBe(true)
      )
      return r
    }
    const msg = { role: 'assistant', content: [{ type: 'text', text: 'Final' }], timestamp: 99 }
    const endFrames = [
      { type: 'message_end', message: msg },
      { type: 'turn_end' },
      { type: 'agent_end' },
      { type: 'agent_settled' }
    ]
    const e = await runEnded('end', endFrames, null)
    expect(e.writes).toEqual([])
    expect(e.text()).toContain('"state":"completed"')
    const tool = { type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: {} }
    const k = await runEnded('kill', [tool], 'SIGKILL')
    expect(k.acks).toContainEqual([3, undefined])

    let current = true
    const opts = { freshOwed: true, attach: () => attachOf(), isCurrent: () => current }
    const st = makeReattached('stale', opts)
    await st.relayed.child.start(0)
    st.session.turns.markAdopted('t-0', 'idle')
    st.session.turns.receive({ type: 'agent_start' })
    st.session.turns.interruptAdopted('t-0')
    expect(st.session.turns.working).toBe(true)
    st.session.turns.markAdopted('t-1')
    st.session.turns.commandCompleted()
    expect(piSessionRelayOpenWork(st.session, true)?.turn).toEqual([])
    const opening = st.session.open(new AbortController().signal)
    current = false
    const reqId = `orca-${st.session.connection.requestIdPrefix}-1`
    st.sink().line('relayData', 1, stateReply(reqId, false))
    await expect(opening).rejects.toThrow('Pi closed while starting')
    st.session.fail(new Error('sink failed'))
    const live = () => st.session.startup.assertLive(new AbortController().signal, true)
    expect(live).toThrow('sink failed')
    st.session.openedLink = prevLink
    st.relayed.child.releaseOutput()
    await vi.waitFor(() => expect(st.relayed.child.replayAcked()).toBe(true))
    expect(await piSessionKeptOutgrown(st.session, false, async () => false)).toBe(true)
    await st.session.close()
  })

  it('anchors replayed relative usage-limit waits to error time and omits stale or untimed ones', async () => {
    const ERROR_AT = Date.parse('2026-12-22T01:00:00.000Z')
    const RECONNECT_AT = Date.parse('2026-12-22T01:10:00.000Z')
    const EXPECTED_RESET_AT = Date.parse('2026-12-22T01:30:00.000Z')
    const PAST_RECONNECT_AT = Date.parse('2026-12-22T01:45:00.000Z')
    const RELATIVE_LIMIT =
      'You have hit your ChatGPT usage limit (plus plan). Try again in ~30 min.'
    const ABSOLUTE_LIMIT =
      '429: {"code":"AccountQuotaExceeded","message":"It will reset at 2026-12-22T02:00:00Z."}'
    const ABSOLUTE_RESET_AT = Date.parse('2026-12-22T02:00:00.000Z')

    const statusFailures = (transitions: unknown[]) => {
      const found: unknown[] = []
      const walk = (value: unknown): void => {
        if (!value || typeof value !== 'object') {
          return
        }
        if (Array.isArray(value)) {
          value.forEach(walk)
          return
        }
        if ('kind' in value && value.kind === 'status' && 'failure' in value && value.failure) {
          found.push(value.failure)
          return
        }
        Object.values(value).forEach(walk)
      }
      walk(transitions)
      return found
    }

    const runReplay = async (
      id: string,
      nowMs: number,
      replayedFrames: unknown[],
      options?: { liveFrames?: unknown[]; agentExited?: boolean }
    ) => {
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs)
      try {
        let nextSeq = replayedFrames.length + 2
        const exit = options?.agentExited ? { code: 0, signal: null } : null
        const m = makeReattached(id, {
          agentExited: options?.agentExited,
          attach: (sink) => {
            replayedFrames.forEach((f, i) => sink.line('relayData', i + 3, JSON.stringify(f)))
            if (exit) {
              sink.exit(exit)
            }
            return attachOf({ replayThroughSeq: nextSeq, exit })
          },
          onWrite: (data, sink) => {
            const raw: unknown = JSON.parse(data.trim())
            if (
              typeof raw === 'object' &&
              raw !== null &&
              'id' in raw &&
              typeof raw.id === 'string'
            ) {
              sink.line('relayData', ++nextSeq, stateReply(raw.id, false))
            }
          }
        })
        await m.relayed.child.start(2)
        await m.session.open(new AbortController().signal)
        await vi.waitFor(() => expect(m.session.turns.working).toBe(false))
        if (options?.liveFrames) {
          for (const frame of options.liveFrames) {
            m.sink().line('relayData', ++nextSeq, JSON.stringify(frame))
          }
          await vi.waitFor(() => expect(statusFailures(m.transitions).length).toBeGreaterThan(1))
        }
        const failures = statusFailures(m.transitions)
        await m.session.close()
        return failures
      } finally {
        nowSpy.mockRestore()
      }
    }

    // Replayed error at 1:00 saying 30m, reconnected at 1:10 -> resetsAt is 1:30 (not 1:40),
    // including when auto_retry_end follows message_end without its own timestamp.
    expect(
      await runReplay('replay-relative-retry', RECONNECT_AT, [
        {
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [],
            stopReason: 'error',
            errorMessage: RELATIVE_LIMIT,
            timestamp: ERROR_AT
          }
        },
        { type: 'auto_retry_end', success: false, finalError: RELATIVE_LIMIT },
        { type: 'agent_settled' }
      ])
    ).toEqual([
      {
        kind: 'usageLimitReached',
        detail: { text: RELATIVE_LIMIT, audience: 'person' },
        usageLimit: { resetsAt: EXPECTED_RESET_AT }
      }
    ])

    // Replayed error from an already-exited relay also anchors to the error timestamp.
    expect(
      await runReplay(
        'replay-ended-relative',
        RECONNECT_AT,
        [
          {
            type: 'message_end',
            message: {
              role: 'assistant',
              content: [],
              stopReason: 'error',
              errorMessage: RELATIVE_LIMIT,
              timestamp: ERROR_AT
            }
          },
          { type: 'agent_settled' }
        ],
        { agentExited: true }
      )
    ).toEqual([
      {
        kind: 'usageLimitReached',
        detail: { text: RELATIVE_LIMIT, audience: 'person' },
        usageLimit: { resetsAt: EXPECTED_RESET_AT }
      }
    ])

    // Replayed error at 1:00 saying 30m, reconnected at 1:45 (reset already elapsed) -> omit resetsAt.
    expect(
      await runReplay('replay-past-reset', PAST_RECONNECT_AT, [
        {
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [],
            stopReason: 'error',
            errorMessage: RELATIVE_LIMIT,
            timestamp: ERROR_AT
          }
        },
        { type: 'agent_settled' }
      ])
    ).toEqual([
      {
        kind: 'usageLimitReached',
        detail: { text: RELATIVE_LIMIT, audience: 'person' }
      }
    ])

    // Replayed auto_retry_start clears the prior attempt's timestamp so an untimed retry failure
    // omits relative resetsAt, while live errors after replay still compute resetsAt from now.
    expect(
      await runReplay(
        'replay-untimed-then-live',
        RECONNECT_AT,
        [
          {
            type: 'message_end',
            message: {
              role: 'assistant',
              content: [],
              stopReason: 'error',
              errorMessage: RELATIVE_LIMIT,
              timestamp: ERROR_AT
            }
          },
          { type: 'auto_retry_start', errorMessage: RELATIVE_LIMIT },
          { type: 'auto_retry_end', success: false, finalError: RELATIVE_LIMIT },
          { type: 'agent_settled' }
        ],
        {
          liveFrames: [
            { type: 'agent_start' },
            {
              type: 'message_end',
              message: {
                role: 'assistant',
                content: [],
                stopReason: 'error',
                errorMessage: RELATIVE_LIMIT
              }
            },
            { type: 'agent_settled' }
          ]
        }
      )
    ).toEqual([
      {
        kind: 'usageLimitReached',
        detail: { text: RELATIVE_LIMIT, audience: 'person' }
      },
      {
        kind: 'usageLimitReached',
        detail: { text: RELATIVE_LIMIT, audience: 'person' },
        usageLimit: { resetsAt: RECONNECT_AT + 30 * 60_000 }
      }
    ])

    // Replayed error without a timestamp still preserves an absolute reset time.
    expect(
      await runReplay('replay-untimed-absolute', RECONNECT_AT, [
        { type: 'auto_retry_end', success: false, finalError: ABSOLUTE_LIMIT },
        { type: 'agent_settled' }
      ])
    ).toEqual([
      {
        kind: 'usageLimitReached',
        detail: { text: ABSOLUTE_LIMIT, audience: 'person' },
        usageLimit: { resetsAt: ABSOLUTE_RESET_AT }
      }
    ])
  })
})
