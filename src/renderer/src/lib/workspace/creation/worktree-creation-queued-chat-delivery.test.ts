import { afterEach, describe, expect, it, vi } from 'vitest'
import { capturePendingCreationQueuedChatMessages } from './worktree-creation-queued-chat-messages'

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  // A host that takes queue requests: before the fix, every message went as one.
  hostSupports: vi.fn(async () => true)
}))

vi.mock(
  '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender',
  () => ({ sendStructuredAgentSessionMessage: mocks.send })
)
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  structuredAgentSessionHostSupports: mocks.hostSupports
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
})
