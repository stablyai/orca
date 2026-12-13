import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentJoinsTurn,
  capturePendingCreationQueuedChatMessages
} from './worktree-creation-queued-chat-messages'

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

  it('join the turn only for agents that take mid-turn input on every session', () => {
    expect(agentJoinsTurn('claude')).toBe(true)
    expect(agentJoinsTurn('codex')).toBe(true)
    // These settle steering per session; without it a mid-turn send cancels the opening prompt.
    expect(agentJoinsTurn('gemini')).toBe(false)
    expect(agentJoinsTurn('omp')).toBe(false)
    expect(agentJoinsTurn(null)).toBe(false)
    // A host that lists them without injection is believed.
    expect(agentJoinsTurn('claude', { capabilities: { steering: 'queue' } })).toBe(false)
    expect(agentJoinsTurn('codex', { capabilities: { steering: 'inject' } })).toBe(true)
    expect(agentJoinsTurn('gemini', { capabilities: { steering: 'inject' } })).toBe(false)
  })

  it('forwards upload progress and abort controls when delivering queued remote attachments', async () => {
    const scope = 'pending-worktree-creation:remote-controls'
    const staging =
      await import('@/components/native-chat/drafts/native-chat-draft-attachment-staging')
    const prepareSpy = vi.fn(async (input, _session, controls) => {
      expect(controls?.onProgress).toBeTypeOf('function')
      expect(controls?.signal).toBeInstanceOf(AbortSignal)
      controls?.onProgress?.()
      return input
    })
    const releaseSpy = vi.fn()
    const captureSpy = vi
      .spyOn(staging, 'captureNativeChatStagedInput')
      .mockReturnValueOnce({ prepare: prepareSpy, release: releaseSpy })

    mocks.send.mockImplementation((sendInput) => {
      const abort = new AbortController()
      const onProgress = vi.fn()
      const outcome = sendInput
        .prepareAttachments(
          { text: sendInput.text, attachments: sendInput.attachments },
          () => true,
          { onProgress, signal: abort.signal }
        )
        .then(() => {
          expect(onProgress).toHaveBeenCalledTimes(1)
          return 'recorded'
        })
      return { clientMessageId: 'm-remote', outcome }
    })

    const delivery = capturePendingCreationQueuedChatMessages(scope, {
      queuedChatMessages: [{ id: 'q1', text: '@/tmp/clip.mov' }]
    })
    await delivery.deliver({
      sessionId: 'session-remote',
      target: { kind: 'environment', environmentId: 'env-1' },
      joinsTurn: true,
      firstMessage: Promise.resolve(true),
      isLive: () => true
    })

    expect(prepareSpy).toHaveBeenCalledOnce()
    expect(releaseSpy).toHaveBeenCalledOnce()
    captureSpy.mockRestore()
  })
})
