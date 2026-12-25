import { basename, dirname } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DSH_LAUNCH_SPEC } from '../../../dsh/dsh-acp-launch-spec'
import { dshGatewayCurrentCheck } from '../../../dsh/dsh-gateway-key'
import {
  acpSpawnedChildFields,
  type AcpStructuredChild
} from '../../session/children/acp-structured-child'
import type { AcpStructuredSession } from '../../session/acp-structured-session-contract'
import { admitAcpDispatch } from '../../turns/acp-dispatch-rejection'
import { acpTurnModelGuard } from '../../turns/acp-model-confirmation'
import {
  acpChildKeptLaunchOutgrown,
  acpSkipSettledWake
} from '../../session/acp-child-relay-open-work'
import type {
  ProviderRelayChannel,
  ProviderRelaySink
} from '../../../provider-relay/provider-relay-channel'
import { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import { relayedManagedProcess } from '../../../provider-relay/relayed-managed-process'
import { createAcpAgentConnection } from '../acp-agent-connection'
import type { AcpSessionEvent } from '../../protocol/acp-session-events'
import { ProviderRelayKeptState } from '../../../daemon/provider-relay/provider-relay-kept-state'
import { jsonRpcResultOf } from '../../../provider-relay/relayed-json-rpc-lines'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp-dialects/antigravity-dialect'
import { acpKeptAgent, restorableAcpSession } from '../acp-kept-agent'
import { acpRelayKeep } from '../acp-kept-agent-state'
import { AcpRelayTurns } from '../acp-relay-turns'

const policy = () => ({ idleStopMs: null, markers: [] })
const line = (message: Record<string, unknown>): string =>
  JSON.stringify({ jsonrpc: '2.0', ...message })
const update = (sessionUpdate: string, rest: Record<string, unknown>): string =>
  line({
    method: 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate, ...rest } }
  })

/** A kept ACP agent as the daemon hands it back: what it kept, then its spool; `exits` ends it mid-attach. */
function keptAgent(exits: boolean) {
  const closes = vi.fn(async () => ({}))
  let sink: ProviderRelaySink | null = null
  const writes: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relayed child calls only these channel members.
  const channel = {
    bind: (_relayId: string, bound: ProviderRelaySink) => {
      sink = bound
      return () => {}
    },
    attach: async () => {
      sink?.line('relayInitialize', 0, line({ id: 1, result: { protocolVersion: 1 } }))
      sink?.line('relayKept', 2, line({ id: 2, result: { sessionId: 's1', configOptions: [] } }))
      sink?.line('relayKept', 3, update('current_mode_update', { currentModeId: 'plan' }))
      sink?.line(
        'relayData',
        4,
        update('agent_message_chunk', { content: { type: 'text', text: 'last words' } })
      )
      if (exits) {
        sink?.exit({ code: 0, signal: null })
      }
      return {
        replayThroughSeq: 4,
        pending: [],
        maxClientRequestId: 2,
        initializeResultSent: true,
        stderrTail: '',
        exit: exits ? { code: 0, signal: null } : null,
        kept: [
          { seq: 2, name: 'a:session/new' },
          { seq: 3, name: 'l:"sessionUpdate":"current_mode_update"' }
        ]
      }
    },
    write: async (_relayId: string, data: string) => {
      writes.push(data)
      return {}
    },
    ack: async () => ({}),
    scheduleAck: (run: () => void) => {
      const timer = setTimeout(run, 1_000)
      return () => clearTimeout(timer)
    },
    close: closes,
    detach: async () => ({})
  } as unknown as ProviderRelayChannel
  const child = new RelayedProviderChild({
    channel,
    relayId: 'r',
    pid: 42,
    policy,
    passWhileHeld: () => false
  })
  return { child, writes, closes }
}

describe('kept ACP agent reattach', () => {
  it.each([false, true])(
    'rechecks the live DSH gateway on each send (reattached: %s)',
    async (reattached) => {
      const cwd = dirname(process.execPath)
      const spec = {
        ...DSH_LAUNCH_SPEC,
        command: basename(process.execPath),
        installDirectories: () => []
      }
      const gateway = {
        enabled: true,
        baseUrl: 'https://localhost:8080/v1',
        model: 'one',
        api: 'openai-responses' as const
      }
      const env = { ORCA_DSH_GATEWAY_API_KEY: 'initial' }
      const settings = {
        dshLocalGateway: gateway,
        agentDefaultEnv: { dsh: { ...env, OTHER: 'one' } }
      }
      spec.scrubEnvironment?.(env, {}, undefined, settings)
      const textTaskLaunch = {
        resolveEnvironment: async () => ({ PATH: cwd }),
        dataDirectory: cwd
      }
      let acked = false
      const kept = reattached
        ? {
            replaySettled: async () => undefined,
            get launchOutgrown() {
              return acked ? undefined : false
            }
          }
        : null
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the ready child, relay, and queued send guards are exercised.
      const session = {
        ...acpSpawnedChildFields(
          { isDshGatewayCurrent: dshGatewayCurrentCheck(env, () => settings) },
          kept
        ),
        spec,
        cwd,
        connection: { kept },
        lane: {},
        turns: { running: true }
      } as unknown as AcpStructuredChild & AcpStructuredSession
      const refresh = (busy: boolean) =>
        acpChildKeptLaunchOutgrown(session, false, async () => busy, { textTaskLaunch })
      const queued = acpTurnModelGuard(session, undefined)
      settings.agentDefaultEnv.dsh.OTHER = 'two'
      expect(acpSkipSettledWake(session)).toBe(false)
      expect(queued.rejectBeforeStart?.()).toBeNull()
      settings.agentDefaultEnv.dsh.ORCA_DSH_GATEWAY_API_KEY = 'rotated'
      expect(await refresh(true)).toBe('pending')
      expect(acpSkipSettledWake(session)).toBe(true)
      expect(queued.rejectBeforeStart?.()).toBeTruthy()
      const write = vi.fn()
      await expect(admitAcpDispatch(session, undefined, () => true, write)).rejects.toMatchObject({
        reason: 'tools'
      })
      expect(write).not.toHaveBeenCalled()
      expect(await refresh(false)).toBe(reattached ? 'pending' : true)
      acked = true
      expect(await refresh(false)).toBe(true)
      settings.agentDefaultEnv.dsh.ORCA_DSH_GATEWAY_API_KEY = 'initial'
      expect(await refresh(false)).toBeUndefined()
      gateway.model = 'two'
      expect(await refresh(false)).toBe(true)
      gateway.model = 'one'
      gateway.enabled = false
      expect(await refresh(false)).toBe(true)
    }
  )

  it('keeps a stale DSH relay until work settles and a replacement program can be found', async () => {
    const cwd = dirname(process.execPath)
    const kept = {
      gatewayChanged: true,
      freshOwed: true,
      launchOutgrown: true,
      replaySettled: vi.fn()
    }
    const spec = {
      ...DSH_LAUNCH_SPEC,
      command: 'missing-dsh-fixture',
      installDirectories: () => []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a ready DSH relay only reads these launch and replay fields.
    const session = {
      spec,
      cwd,
      connection: { kept },
      lane: {},
      turns: {}
    } as unknown as Parameters<typeof acpChildKeptLaunchOutgrown>[0]
    const textTaskLaunch = {
      resolveEnvironment: async () => ({ PATH: dirname(process.execPath) }),
      dataDirectory: cwd
    }
    const refresh = (busy: boolean) =>
      acpChildKeptLaunchOutgrown(session, false, async () => busy, { textTaskLaunch })
    expect(acpSkipSettledWake(session)).toBe(true)
    expect(await refresh(true)).toBe('pending')
    expect(kept.replaySettled).not.toHaveBeenCalled()
    expect(await refresh(false)).toBe('pending')
    expect(kept.replaySettled).toHaveBeenCalledOnce()
    spec.command = basename(process.execPath)
    expect(await refresh(false)).toBe(true)
    kept.gatewayChanged = false
    expect(acpSkipSettledWake(session)).toBe(false)
    expect(await refresh(true)).toBe(false)
  })

  it('never closes a kept agent while quit hands it to the daemon', async () => {
    const { child, closes } = keptAgent(false)
    await child.start(1)
    const managed = relayedManagedProcess(child)
    // Quit's own detach is still saving and acking when an abandoned start closes the agent.
    const detaching = child.detach(policy())
    await managed.close()
    await detaching
    expect(child.handedOff).toBe(true)
    expect(closes).not.toHaveBeenCalled()
  })

  it('hands a kept agent to the daemon on every close during quit, never closing it', async () => {
    const { child, closes } = keptAgent(false)
    await child.start(1)
    // As quit's own detach does: it takes the chat's agent once, so a second caller gets false.
    let taken = false
    const handOff = () => {
      const first = !taken
      taken = true
      return first ? child.detach(policy()).then(() => true) : Promise.resolve(false)
    }
    const managed = relayedManagedProcess(child, handOff)
    // Both the abandoned launch and the connection's own close arrive while the hand-off settles.
    await Promise.all([managed.close(), managed.close()])
    expect(child.handedOff).toBe(true)
    expect(closes).not.toHaveBeenCalled()
  })

  it('answers initialize and the session start from what was kept, never reaching the agent', async () => {
    const { child, writes } = keptAgent(false)
    await child.start(1)
    const connection = createAcpAgentConnection(
      { command: 'agent', args: [], cwd: '/tmp' },
      {
        relayed: {
          managed: relayedManagedProcess(child),
          child,
          reattached: true,
          turns: new AcpRelayTurns()
        }
      }
    )
    const events: AcpSessionEvent[] = []
    const kinds = () =>
      events.map((event) => event.kind === 'known' && event.notification.update.sessionUpdate)
    connection.subscribe((event) => events.push(event))
    await expect(connection.initialize()).resolves.toMatchObject({ protocolVersion: 1 })
    await expect(
      connection.start({ cwd: '/tmp', mcpServers: [], sessionId: 's1' })
    ).resolves.toMatchObject({ kind: 'load', sessionId: 's1' })
    // The mode changed after the start applies before anything new; the spool waits for release.
    expect(kinds()).toEqual(['current_mode_update'])
    connection.kept?.releaseOutput()
    await vi.waitFor(() => expect(kinds()).toEqual(['current_mode_update', 'agent_message_chunk']))
    // A later start returns the running session; nothing is sent to the agent.
    await expect(connection.start({ cwd: '/tmp', mcpServers: [] })).resolves.toMatchObject({
      sessionId: 's1'
    })
    expect(writes).toEqual([])
  })

  it('opens an agent that ended while Orca was closed, so its last output reaches the chat', async () => {
    const { child } = keptAgent(true)
    await child.start(1)
    expect(restorableAcpSession(acpKeptAgent(child), 's1')).toMatchObject({ sessionId: 's1' })
    const { child: live } = keptAgent(false)
    await live.start(1)
    expect(restorableAcpSession(acpKeptAgent(live), 's1')).toMatchObject({ sessionId: 's1' })
    // A kept agent running another session than the chat's can't carry it on either.
    expect(restorableAcpSession(acpKeptAgent(live), 's2')).toBeNull()
  })

  it('checks the kept reopen request session id when answer and request share a seq', async () => {
    let sink: ProviderRelaySink | null = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relayed child calls only these channel members.
    const channel = {
      bind: (_relayId: string, bound: ProviderRelaySink) => {
        sink = bound
        return () => {}
      },
      attach: async () => {
        sink?.line('relayInitialize', 0, line({ id: 1, result: { protocolVersion: 1 } }))
        sink?.line('relayKept', 2, line({ id: 2, result: { configOptions: [] } }))
        sink?.line(
          'relayKept',
          2,
          line({ id: 2, method: 'session/load', params: { sessionId: 's1', cwd: '/tmp' } })
        )
        return {
          replayThroughSeq: 2,
          pending: [],
          maxClientRequestId: 2,
          initializeResultSent: true,
          stderrTail: '',
          exit: null,
          kept: [
            { seq: 2, name: 'a:session/load' },
            { seq: 2, name: 'q:session/load' }
          ]
        }
      },
      write: async () => ({}),
      ack: async () => ({}),
      scheduleAck: () => () => {},
      close: async () => ({}),
      detach: async () => ({})
    } as unknown as ProviderRelayChannel
    const child = new RelayedProviderChild({
      channel,
      relayId: 'r-reopen',
      pid: 43,
      policy,
      passWhileHeld: () => false
    })
    await child.start(1)
    expect(restorableAcpSession(acpKeptAgent(child), 's1')).toMatchObject({
      kind: 'resume',
      sessionId: 's1'
    })
    expect(restorableAcpSession(acpKeptAgent(child), 's2')).toBeNull()
  })

  it.each(['session/load', 'session/resume'] as const)(
    'keeps %s reopen request on a distinct seq so legacy single-line readers never lose the answer',
    async (method) => {
      const keptState = new ProviderRelayKeptState()
      keptState.configure(acpRelayKeep(ANTIGRAVITY_ACP_DIALECT))
      keptState.sendOnAttach = true
      const requestLine = line({ id: 2, method, params: { sessionId: 's1', cwd: '/tmp' } })
      const answerLine = line({ id: 2, result: { configOptions: [] } })
      keptState.observeRequest('n:2', 2, method, requestLine)
      keptState.observeAnswer('n:2', true, { seq: 2, line: answerLine })
      const { records, lines } = keptState.snapshot()

      // Legacy pre-#53558 RelayedProviderKeptLines stored one line per seq in arrival order.
      const legacyLines = new Map<number, string>()
      for (const record of records) {
        legacyLines.set(record.seq, record.line)
      }
      const answerEntry = lines.find((entry) => entry.name === `a:${method}`)
      const requestEntry = lines.find((entry) => entry.name === `q:${method}`)
      expect(answerEntry).toBeDefined()
      expect(requestEntry).toBeDefined()
      expect(requestEntry?.seq).not.toBe(answerEntry?.seq)
      expect(
        jsonRpcResultOf(answerEntry ? (legacyLines.get(answerEntry.seq) ?? null) : null)
      ).toEqual({
        configOptions: []
      })

      let sink: ProviderRelaySink | null = null
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relayed child calls only these channel members.
      const channel = {
        bind: (_relayId: string, bound: ProviderRelaySink) => {
          sink = bound
          return () => {}
        },
        attach: async () => {
          sink?.line('relayInitialize', 0, line({ id: 1, result: { protocolVersion: 1 } }))
          for (const record of records) {
            sink?.line('relayKept', record.seq, record.line)
          }
          return {
            replayThroughSeq: 2,
            pending: [],
            maxClientRequestId: 2,
            initializeResultSent: true,
            stderrTail: '',
            exit: null,
            kept: lines
          }
        },
        write: async () => ({}),
        ack: async () => ({}),
        scheduleAck: () => () => {},
        close: async () => ({}),
        detach: async () => ({})
      } as unknown as ProviderRelayChannel
      const child = new RelayedProviderChild({
        channel,
        relayId: `r-${method}`,
        pid: 44,
        policy,
        passWhileHeld: () => false
      })
      await child.start(1)
      expect(restorableAcpSession(acpKeptAgent(child), 's1')).toMatchObject({
        kind: 'resume',
        sessionId: 's1'
      })
      expect(restorableAcpSession(acpKeptAgent(child), 's2')).toBeNull()
    }
  )
})
