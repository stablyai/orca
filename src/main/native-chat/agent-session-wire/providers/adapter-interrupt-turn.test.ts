import { describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../../../acp/acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../../../acp/journal/acp-structured-lane'
import type { AcpStructuredSession } from '../../../acp/session/acp-structured-session-contract'
import { interruptAcpStructuredTurn } from '../../../acp/turns/acp-structured-stop'
import { AcpStructuredTurns } from '../../../acp/turns/acp-structured-turns'
import { ClaudeControlRequestError } from '../../../claude/sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeSession } from '../../../claude/structured/claude-structured-session-state'
import { interruptClaudeTurnOnly } from '../../../claude/structured/turns/claude-structured-control-actions'
import { CodexAppServerRequestError } from '../../../codex/app-server/codex-app-server-request-error'
import { interruptCodexStructuredTurn } from '../../../codex/structured/prompts/codex-structured-prompt-ownership'
import type { CodexSession } from '../../../codex/structured/session-lifecycle/codex-structured-session-state'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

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
      translator: { currentTurnId: 'claude-turn-1', commandTurnId: null },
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

  it('ACP (Antigravity) awaits session/cancel without withdrawing pending input or arming recycle timeout', async () => {
    vi.useFakeTimers()
    const lane = new AcpStructuredLane({
      sink: { tryAppendTransition: () => ({ accepted: true }) },
      sessionId: 'chat-agy',
      providerSessionId: 'agy-session-1',
      agent: 'antigravity',
      agentName: 'Antigravity',
      generation: 'gen-1',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      logger: createStructuredAgentSessionLogger(),
      onInputAccepted: (id) => turns.accept(id),
      onFailed: (reason) => {
        throw new Error(reason)
      }
    })
    const first = Promise.withResolvers<{ stopReason: 'cancelled' }>()
    const prompt = vi.fn(() => first.promise)
    const cancel = vi.fn(async () => {})
    const requestExtension = vi.fn(async () => ({}))
    const withdrawRequests = vi.fn()
    const onCancelTimeout = vi.fn()
    const settle = vi.fn()
    const turns = new AcpStructuredTurns({
      connection: { prompt, cancel, requestExtension },
      lane,
      withdrawRequests,
      agentName: 'Antigravity',
      now: () => 10,
      settle,
      onCancelTimeout,
      cancelGraceMs: 10,
      sessionLost: (error) => {
        throw error
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies the ready ACP session fields interruptAcpStructuredTurn reads.
    const session = {
      phase: 'ready',
      ended: false,
      journalClosed: null,
      fence: 1,
      lane,
      turns,
      connection: { cancel }
    } as unknown as AcpStructuredSession
    try {
      turns.dispatch(
        { clientMessageId: 'turn-1', requestedAt: 1, prompt: [{ type: 'text', text: 'Long run' }] },
        'cancel'
      )
      expect(turns.running).toBe(true)
      const turnId = lane.openTurnId!

      const ok = await interruptAcpStructuredTurn(session, {
        sessionId: 'chat-agy',
        turnId,
        fence: 1
      })
      expect(ok).toEqual({ cancelled: true, turnId })
      expect(cancel).toHaveBeenCalledTimes(1)
      expect(withdrawRequests).not.toHaveBeenCalled()

      // Even past cancelGraceMs, turn-only interrupt must never trigger watchdog recycle.
      await vi.advanceTimersByTimeAsync(30)
      expect(onCancelTimeout).not.toHaveBeenCalled()

      // A rejected session/cancel write surfaces as { cancelled: false }.
      cancel.mockRejectedValueOnce(new Error('write failed'))
      const failed = await interruptAcpStructuredTurn(session, {
        sessionId: 'chat-agy',
        turnId,
        fence: 1
      })
      expect(failed).toEqual({ cancelled: false })

      first.resolve({ stopReason: 'cancelled' })
      await turns.whenIdle()
      expect(turns.running).toBe(false)
    } finally {
      turns.end('test cleanup')
      vi.useRealTimers()
    }
  })
})
