import { describe, expect, it, vi } from 'vitest'
import { AcpStructuredSessionAdapter } from '../../../acp/session/acp-structured-session-adapter'
import { ClaudeControlRequestError } from '../../../claude/sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeSession } from '../../../claude/structured/claude-structured-session-state'
import { interruptClaudeTurnOnly } from '../../../claude/structured/turns/claude-structured-control-actions'
import { CodexAppServerRequestError } from '../../../codex/app-server/codex-app-server-request-error'
import { interruptCodexStructuredTurn } from '../../../codex/structured/prompts/codex-structured-prompt-ownership'
import type { CodexSession } from '../../../codex/structured/session-lifecycle/codex-structured-session-state'
import { routeSupportsTurnInterrupt } from './structured-agent-session-acquisition-route'

describe('provider turn-only interruptTurn', () => {
  it('Codex sends turn/interrupt with threadId/turnId without retiring the process or leaking completed turns', async () => {
    const request = vi.fn(async () => ({}))
    const activeTurnIds = new Set<string>(['turn-1'])
    const abortedTurnIds = new Set<string>()
    const endTurn = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the CodexSession fields interruptCodexStructuredTurn reads.
    const session = {
      sessionId: 'chat-codex',
      threadId: 'thread-1',
      fence: 3,
      ended: false,
      activeTurnIds,
      abortedTurnIds,
      dispatchEchoes: {
        hasOpened: () => false,
        endTurn
      },
      connection: { request }
    } as unknown as CodexSession
    const sessions = new Map<string, CodexSession>([['chat-codex', session]])

    const ok = await interruptCodexStructuredTurn(
      { sessionId: 'chat-codex', turnId: 'turn-1', fence: 3 },
      sessions,
      5_000
    )

    expect(ok).toEqual({ cancelled: true, turnId: 'turn-1' })
    expect(request).toHaveBeenCalledExactlyOnceWith(
      'turn/interrupt',
      { threadId: 'thread-1', turnId: 'turn-1' },
      { timeoutMs: 5_000 }
    )
    expect(abortedTurnIds.has('turn-1')).toBe(true)
    expect(endTurn).toHaveBeenCalledWith('thread-1', 'turn-1', { status: 'interrupted' })

    // If turn/completed arrived before the interrupt continuation, abortedTurnIds must not retain it.
    request.mockImplementationOnce(async () => {
      activeTurnIds.delete('turn-fast')
      return {}
    })
    activeTurnIds.add('turn-fast')
    await interruptCodexStructuredTurn(
      { sessionId: 'chat-codex', turnId: 'turn-fast', fence: 3 },
      sessions,
      5_000
    )
    expect(abortedTurnIds.has('turn-fast')).toBe(false)

    request.mockRejectedValueOnce(
      new CodexAppServerRequestError('turn/interrupt', -32600, 'Turn is not active')
    )
    const refused = await interruptCodexStructuredTurn(
      { sessionId: 'chat-codex', turnId: 'turn-2', fence: 3 },
      sessions,
      5_000
    )
    expect(refused).toMatchObject({ cancelled: false, refusal: { turnNotRunning: true } })
  })

  it('Claude calls query.interrupt() without cancelQueued or withdrawing queued sends', async () => {
    const interrupt = vi.fn(async () => ({ still_queued: ['queued-user-1'] }))
    const cancelAsyncMessage = vi.fn(async () => true)
    const dispatchWaiters = [{ clientMessageId: 'queued-user-1', dispatchSequence: 2 }]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the ClaudeSession fields interruptClaudeTurnOnly reads.
    const session = {
      fence: 2,
      capabilities: ['interrupt_cancel_queued_v1'],
      translator: {
        currentTurnId: 'claude-turn-1',
        commandTurnId: null,
        journalPrompts: { markTurnStopped: () => () => {} }
      },
      dispatchWaiters,
      connection: { interrupt, cancelAsyncMessage }
    } as unknown as ClaudeSession
    const sessions = new Map<string, ClaudeSession>([['chat-claude', session]])

    const ok = await interruptClaudeTurnOnly(
      { sessionId: 'chat-claude', turnId: 'claude-turn-1', fence: 2 },
      sessions,
      2_000
    )

    expect(ok).toEqual({ cancelled: true, turnId: 'claude-turn-1' })
    expect(interrupt).toHaveBeenCalledExactlyOnceWith({ timeoutMs: 2_000 })
    expect(cancelAsyncMessage).not.toHaveBeenCalled()
    expect(dispatchWaiters).toHaveLength(1)

    interrupt.mockRejectedValueOnce(new ClaudeControlRequestError('interrupt', 'not running'))
    const refused = await interruptClaudeTurnOnly(
      { sessionId: 'chat-claude', turnId: 'claude-turn-1', fence: 2 },
      sessions,
      2_000
    )
    expect(refused).toMatchObject({ cancelled: false })
  })

  it('ACP adapter does not advertise turn-only interruptTurn', () => {
    expect('interruptTurn' in AcpStructuredSessionAdapter.prototype).toBe(false)
    expect(routeSupportsTurnInterrupt(undefined, 'chat-agy', 'antigravity')).toBe(false)
  })
})
