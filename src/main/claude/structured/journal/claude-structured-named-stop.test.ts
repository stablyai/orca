import { expect, it, vi } from 'vitest'
import type { ClaudeSession } from '../claude-structured-session-state'
import { cancelClaudeStructuredTurn } from './claude-structured-prompt-ownership'

type InterruptOptions = { cancelQueued?: boolean; timeoutMs?: number }

function claudeSession(interrupt: ReturnType<typeof vi.fn>) {
  const followUp = {
    acceptsResult: true,
    clientMessageId: 'follow-up-b',
    sentUuid: 'uuid-b',
    dispatchSequence: 2,
    requestedAt: 1,
    replayContentKey: 'content-b',
    resolve: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the ClaudeSession fields named Stop reads.
  const session = {
    acquisitionGeneration: 'generation-1',
    capabilities: ['interrupt_cancel_queued_v1'],
    connection: { interrupt },
    dispatchSequence: 2,
    dispatchWaiters: [followUp],
    retiredDispatchWaiters: [],
    fence: 1,
    translator: {
      commandTurnId: null,
      currentTurnId: 'turn-a',
      journalPrompts: { markTurnStopped: () => () => {} }
    }
  } as unknown as ClaudeSession
  return { session, followUp }
}

it('a named Stop interrupts only turn A and leaves its queued follow-up untouched', async () => {
  const interrupt = vi.fn(async (_options: InterruptOptions) => ({
    cancelled: [],
    still_queued: ['uuid-b']
  }))
  const { session, followUp } = claudeSession(interrupt)
  const onDispatchSettledLate = vi.fn()

  const result = await cancelClaudeStructuredTurn({
    request: { sessionId: 'chat-1', fence: 1, turnId: 'turn-a' },
    sessions: new Map([['chat-1', session]]),
    onDispatchSettledLate
  })

  expect(result).toEqual({ cancelled: true })
  expect(interrupt).toHaveBeenCalledOnce()
  expect(interrupt.mock.calls[0]![0]).not.toHaveProperty('cancelQueued')
  expect(onDispatchSettledLate).not.toHaveBeenCalled()
  expect(followUp.resolve).not.toHaveBeenCalled()
  expect(session.dispatchWaiters).toEqual([followUp])
})

it('an untargeted conversation Stop still cancels queued work', async () => {
  const interrupt = vi.fn(async (_options: InterruptOptions) => ({
    cancelled: ['uuid-b'],
    still_queued: []
  }))
  const { session, followUp } = claudeSession(interrupt)

  await cancelClaudeStructuredTurn({
    request: { sessionId: 'chat-1', fence: 1 },
    sessions: new Map([['chat-1', session]])
  })

  expect(interrupt).toHaveBeenCalledWith(expect.objectContaining({ cancelQueued: true }))
  expect(followUp.resolve).toHaveBeenCalledWith(null)
})
