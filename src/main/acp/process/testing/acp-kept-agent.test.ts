import { describe, expect, it, vi } from 'vitest'
import type {
  ProviderRelayChannel,
  ProviderRelaySink
} from '../../../provider-relay/provider-relay-channel'
import { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import { relayedManagedProcess } from '../../../provider-relay/relayed-managed-process'
import { acpKeptAgent, restorableAcpSession } from '../acp-kept-agent'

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
})
