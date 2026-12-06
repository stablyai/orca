import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentJoinsTurn,
  capturePendingCreationQueuedChatMessages
} from './worktree-creation-queued-chat-messages'

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  // A host that takes queue requests: before the fix, every message went as one.
  hostSupports: vi.fn(async () => true),
  registered: vi.fn((): { agent: string; capabilities: { steering: string } }[] | undefined => [])
}))

vi.mock(
  '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender',
  () => ({ sendStructuredAgentSessionMessage: mocks.send })
)
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  structuredAgentSessionHostSupports: mocks.hostSupports
}))
vi.mock('@/runtime/native-chat/agent-catalogs/host-structured-agents', () => ({
  readHostStructuredAgents: mocks.registered
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => new Map()
}))

afterEach(() => {
  mocks.send.mockReset()
})

describe('messages queued while a worktree is created', () => {
  it('join the first turn in order as soon as the first message is in, without waiting for that turn to end', async () => {
    const outcomes: PromiseWithResolvers<string>[] = []
    mocks.send.mockImplementation(() => {
      const outcome = Promise.withResolvers<string>()
      outcomes.push(outcome)
      return { clientMessageId: `m${outcomes.length}`, outcome: outcome.promise }
    })
    const first = Promise.withResolvers<boolean>()
    const delivery = capturePendingCreationQueuedChatMessages('pending-worktree-creation:c1', {
      queuedChatMessages: [
        { id: 'q1', text: 'and then the tests' },
        { id: 'q2', text: 'and update the docs' }
      ]
    })

    const delivered = delivery.deliver({
      sessionId: 'session-1',
      target: { kind: 'local' },
      joinsTurn: true,
      firstMessage: first.promise,
      isLive: () => true
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Nothing overtakes the first message.
    expect(mocks.send).not.toHaveBeenCalled()

    first.resolve(true)
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledOnce())
    // One send slot: the second waits for the first to be recorded.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mocks.send).toHaveBeenCalledOnce()
    outcomes[0].resolve('recorded')
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2))
    outcomes[1].resolve('recorded')
    await delivered

    expect(mocks.send.mock.calls.map(([input]) => input.text)).toEqual([
      'and then the tests',
      'and update the docs'
    ])
    // A queue request would hold each one as a card until the opening turn ends.
    for (const [input] of mocks.send.mock.calls) {
      expect(input).toMatchObject({ sessionId: 'session-1', target: { kind: 'local' } })
      expect(input).not.toHaveProperty('delivery')
    }
  })

  it('still queue behind the first turn for an agent that would cancel it to take them', async () => {
    mocks.send.mockImplementation(() => ({
      clientMessageId: 'm',
      outcome: Promise.resolve('recorded')
    }))
    const delivery = capturePendingCreationQueuedChatMessages('pending-worktree-creation:c2', {
      queuedChatMessages: [{ id: 'q1', text: 'and then the tests' }]
    })

    await delivery.deliver({
      sessionId: 'session-2',
      target: { kind: 'local' },
      joinsTurn: false,
      firstMessage: Promise.resolve(true),
      isLive: () => true
    })

    expect(mocks.send).toHaveBeenCalledOnce()
    expect(mocks.send.mock.calls[0][0]).toMatchObject({ delivery: 'queue-if-active' })
  })

  it('join the turn only for agents whose host says they take mid-turn input without cancelling', () => {
    mocks.registered.mockReturnValue([
      { agent: 'gemini', capabilities: { steering: 'queue' } },
      { agent: 'pi', capabilities: { steering: 'inject' } }
    ])
    expect(agentJoinsTurn('local', 'gemini')).toBe(false)
    expect(agentJoinsTurn('local', 'pi')).toBe(true)
    // Not listed (yet): the built-in agents inject; anything else is assumed not to.
    expect(agentJoinsTurn('local', 'claude')).toBe(true)
    expect(agentJoinsTurn('local', 'other')).toBe(false)
    mocks.registered.mockReturnValue(undefined)
    expect(agentJoinsTurn('local', 'codex')).toBe(true)
    expect(agentJoinsTurn(undefined, 'gemini')).toBe(false)
    expect(agentJoinsTurn('local', null)).toBe(false)
  })
})
