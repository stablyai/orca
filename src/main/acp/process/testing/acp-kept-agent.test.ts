import { GuideNotWritten } from '../../protocol/acp-session-guidance'
import { describe, expect, it, vi } from 'vitest'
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
function keptAgent(exits: boolean, guideFirst?: boolean, stale = false) {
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
      sink?.line(
        'relayInitialize',
        0,
        line({
          id: 1,
          result: {
            protocolVersion: 1,
            ...(stale && { agentInfo: { name: 'hermes-agent', version: 'test' } })
          }
        })
      )
      if (stale) {
        const commands = update('available_commands_update', {
          availableCommands: [{ name: 'steer', description: 'guide' }]
        })
        sink?.line('relayKept', 1, commands)
        sink?.line('relayData', 1, commands)
      }
      sink?.line('relayKept', 2, line({ id: 2, result: { sessionId: 's1', configOptions: [] } }))
      sink?.line('relayKept', 3, update('current_mode_update', { currentModeId: 'plan' }))
      sink?.line(
        'relayData',
        4,
        update('agent_message_chunk', { content: { type: 'text', text: 'last words' } })
      )
      if (guideFirst !== undefined) {
        for (const id of guideFirst ? [4, 3] : [3, 4]) {
          sink?.line(
            'relayData',
            id === (guideFirst ? 4 : 3) ? 5 : 6,
            line({ id, result: { stopReason: 'end_turn' } })
          )
        }
      }
      if (exits) {
        sink?.exit({ code: 0, signal: null })
      }
      return {
        replayThroughSeq: guideFirst === undefined ? 4 : 6,
        ...(guideFirst !== undefined && {
          guidePair: {
            sessionId: 's1',
            p: 3,
            g: 4,
            clientMessageId: 'g',
            pAnswerSeq: guideFirst ? 6 : 5,
            gAnswerSeq: guideFirst ? 5 : 6
          },
          outstanding: [
            { id: guideFirst ? 3 : 4, method: 'session/prompt', sessionId: 's1', answered: true }
          ]
        }),
        pending: [],
        attachmentId: 'current',
        guideReader: 1,
        maxClientRequestId: 2,
        initializeResultSent: true,
        stderrTail: '',
        exit: exits ? { code: 0, signal: null } : null,
        kept: [
          ...(stale ? [{ seq: 1, name: 'l:"sessionUpdate":"available_commands_update"' }] : []),
          { seq: 2, name: 'a:session/new' },
          { seq: 3, name: 'l:"sessionUpdate":"current_mode_update"' }
        ]
      }
    },
    write: async (_relayId: string, data: string, guide?: { guidePair?: unknown }) => {
      if (guide?.guidePair) {
        throw new Error('Stale guide request')
      }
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
  return {
    child,
    writes,
    closes,
    reply: (id: number) =>
      sink?.line('relayData', 5, line({ id, result: { stopReason: 'end_turn' } }))
  }
}

describe('kept ACP agent reattach', () => {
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

  it.each([true, false])(
    'restores the session without replaying commands older than the start (stale=%s)',
    async (stale) => {
      const { child, writes } = keptAgent(false, undefined, stale)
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
      await vi.waitFor(() =>
        expect(kinds()).toEqual(['current_mode_update', 'agent_message_chunk'])
      )
      // A later start returns the running session; nothing is sent to the agent.
      await expect(connection.start({ cwd: '/tmp', mcpServers: [] })).resolves.toMatchObject({
        sessionId: 's1'
      })
      expect(writes).toEqual([])
    }
  )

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

it.each([false, true])(
  'skips committed primary output while preserving the guide answer, guide first=%s',
  async (guideFirst) => {
    const { child } = keptAgent(false, guideFirst)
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
    const kept = connection.kept!
    const prompts = kept.earlierPrompts()
    expect(prompts.map((item) => item.id).sort()).toEqual([3, 4])
    const events: AcpSessionEvent[] = []
    await connection.initialize()
    await connection.start({ cwd: '/tmp', mcpServers: [], sessionId: 's1' })
    connection.subscribe((event) => events.push(event))
    const settle = vi.fn()
    const answer = prompts.find((prompt) => prompt.id === 4)!.answered(settle)
    kept.cutPrimary()
    kept.releaseOutput()
    await answer
    expect(settle).toHaveBeenCalledTimes(1)
    expect(events).toEqual([])
  }
)

it('rejects only the stale guide, then still writes and receives the primary answer', async () => {
  const { child, reply, writes } = keptAgent(false)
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
  await connection.initialize()
  await connection.start({ cwd: '/tmp', mcpServers: [], sessionId: 's1' })
  connection.kept!.releaseOutput()
  const primary = connection.prompt([{ type: 'text', text: 'primary' }])
  await vi.waitFor(() => expect(writes.length).toBe(1))
  const p = JSON.parse(writes[0]!).id
  const guide = connection.guidance()!
  const rejected = vi.fn()
  await expect(
    guide.send(
      { sessionId: 's1', p, g: guide.reserve().id, clientMessageId: 'g' },
      '/steer hi',
      vi.fn(),
      rejected
    )
  ).rejects.toBeInstanceOf(GuideNotWritten)
  expect(rejected).toHaveBeenCalledWith(expect.any(GuideNotWritten))
  expect(child.stdin.destroyed).toBe(false)
  await connection.cancel()
  expect(writes).toHaveLength(2)
  reply(p)
  await expect(primary).resolves.toEqual({ stopReason: 'end_turn' })
})
