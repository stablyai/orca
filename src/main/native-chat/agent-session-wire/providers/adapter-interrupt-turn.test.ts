import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acpLaunchSpecFor } from '../../../acp/launch/acp-launch-registry'
import { tick, type FakeFrame } from '../../../acp/process/testing/acp-scripted-agent.test-support'
import { isAcpReadySession } from '../../../acp/session/children/acp-structured-child'
import { AcpStructuredSessionAdapter } from '../../../acp/session/acp-structured-session-adapter'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from '../../../acp/session/testing/acp-scripted-run.test-fixture'
import { interruptAcpTurnOnly } from '../../../acp/turns/acp-structured-stop'
import { ClaudeControlRequestError } from '../../../claude/sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeSession } from '../../../claude/structured/claude-structured-session-state'
import { interruptClaudeTurnOnly } from '../../../claude/structured/turns/claude-structured-control-actions'
import { CodexAppServerRequestError } from '../../../codex/app-server/codex-app-server-request-error'
import { interruptCodexStructuredTurn } from '../../../codex/structured/prompts/codex-structured-prompt-ownership'
import type { CodexSession } from '../../../codex/structured/session-lifecycle/codex-structured-session-state'
import { routeSupportsTurnInterrupt } from './structured-agent-session-acquisition-route'

afterEach(removeScriptedAcpRunFolders)

async function openAcpChat() {
  const run = await acquireScriptedAcpRun({ toolFree: false })
  if (!isAcpReadySession(run.session)) {
    throw new Error('scripted ACP session did not open')
  }
  const session = run.session
  const prompts: FakeFrame[] = []
  const cancels: FakeFrame[] = []
  run.agent.on('session/prompt', (frame) => prompts.push(frame))
  run.agent.on('session/cancel', (frame) => cancels.push(frame))
  return {
    ...run,
    session,
    prompts,
    cancels,
    send: (clientMessageId: string, text: string) =>
      session.turns.dispatch(
        { clientMessageId, prompt: [{ type: 'text', text }], requestedAt: 1 },
        'steer'
      )
  }
}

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

  it('ACP adapter advertises turn-only interruptTurn', () => {
    const adapter = new AcpStructuredSessionAdapter({
      spec: acpLaunchSpecFor('kilo')!,
      resolveLaunch: async () => {
        throw new Error('not used')
      },
      readLaunch: async () => {
        throw new Error('not used')
      },
      dataDirectory: tmpdir(),
      connect: () => {
        throw new Error('not used')
      }
    })
    expect(typeof adapter.interruptTurn).toBe('function')
    expect(routeSupportsTurnInterrupt(adapter, 'chat-kilo', 'kilo')).toBe(true)
    expect(routeSupportsTurnInterrupt(undefined, 'chat-agy', 'antigravity')).toBe(false)
  })

  it('ACP refuses a missing or stale turn without cancelling the session', async () => {
    const chat = await openAcpChat()
    expect(await interruptAcpTurnOnly(chat.session, { turnId: 'missing', fence: 1 })).toEqual({
      cancelled: false,
      refusal: { turnNotRunning: true }
    })
    chat.send('m1', 'first')
    await tick()
    const turnId = chat.session.lane.openTurnId!
    expect(
      await interruptAcpTurnOnly(chat.session, { turnId: `${turnId}-stale`, fence: 1 })
    ).toEqual({
      cancelled: false,
      refusal: { turnNotRunning: true }
    })
    expect(await interruptAcpTurnOnly(chat.session, { turnId, fence: 2 })).toEqual({
      cancelled: false,
      refusal: { turnNotRunning: true }
    })
    expect(chat.cancels).toHaveLength(0)
    expect(chat.session.turns.running).toBe(true)
    chat.agent.reply(chat.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
  })

  it('ACP cancels only the running prompt, keeps the child alive, and runs the next message', async () => {
    const chat = await openAcpChat()
    chat.send('m1', 'first')
    await tick()
    const turnId = chat.session.lane.openTurnId!
    expect(await interruptAcpTurnOnly(chat.session, { turnId, fence: 1 })).toEqual({
      cancelled: true,
      turnId
    })
    await tick()
    expect(chat.cancels).toEqual([expect.objectContaining({ params: { sessionId: 'agent-1' } })])
    expect(chat.child.exited).toBe(false)
    expect(chat.child.closes).toBe(0)

    chat.agent.reply(chat.prompts[0]!, { stopReason: 'cancelled' })
    await tick()
    expect(chat.session.lane.openTurnId).toBeNull()
    chat.send('m2', 'next question')
    await tick()
    expect(chat.prompts).toHaveLength(2)
    chat.agent.reply(chat.prompts[1]!, { stopReason: 'end_turn' })
    await tick()
    expect(chat.settled).toEqual([
      { clientMessageId: 'm1', providerIdentity: { provider: 'orca', clientMessageId: 'm1' } },
      { clientMessageId: 'm2', providerIdentity: { provider: 'orca', clientMessageId: 'm2' } }
    ])
    expect(chat.child.exited).toBe(false)
    expect(chat.child.closes).toBe(0)
  })

  it('ACP keeps a queued prompt after interrupt and runs it as the next turn', async () => {
    const chat = await openAcpChat()
    chat.send('m1', 'first')
    await tick()
    const turnId = chat.session.lane.openTurnId!
    chat.send('m2', 'queued follow-up')
    await tick()
    expect(chat.session.turns.heldSends.has('m2')).toBe(true)

    expect(await interruptAcpTurnOnly(chat.session, { turnId, fence: 1 })).toEqual({
      cancelled: true,
      turnId
    })
    expect(chat.session.turns.heldSends.has('m2')).toBe(true)
    chat.agent.reply(chat.prompts[0]!, { stopReason: 'cancelled' })
    await tick()
    expect(chat.prompts).toHaveLength(2)
    expect(chat.settled).toEqual([
      { clientMessageId: 'm1', providerIdentity: { provider: 'orca', clientMessageId: 'm1' } },
      { clientMessageId: 'm2', providerIdentity: { provider: 'orca', clientMessageId: 'm2' } }
    ])
    chat.agent.reply(chat.prompts[1]!, { stopReason: 'end_turn' })
    await tick()
    expect(chat.settled).toEqual([
      { clientMessageId: 'm1', providerIdentity: { provider: 'orca', clientMessageId: 'm1' } },
      { clientMessageId: 'm2', providerIdentity: { provider: 'orca', clientMessageId: 'm2' } }
    ])
    expect(chat.session.turns.heldSends.size).toBe(0)
    expect(chat.child.exited).toBe(false)
  })
})
