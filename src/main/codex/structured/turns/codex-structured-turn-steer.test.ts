import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import {
  CODEX_TURN_OPEN_WAIT_MS,
  createCodexTurnOpenWaits
} from './codex-structured-turn-open-wait'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'

vi.mock('./codex-structured-turn-permission', () => ({
  admitCodexTurnPermission: async (
    _host: unknown,
    _admit: unknown,
    write: (permission: Record<string, unknown>) => { response: Promise<unknown> }
  ) => write({}).response
}))

import { dispatchCodexTurn } from './codex-structured-turn-start'

const body = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'answer' }]
} satisfies Parameters<typeof dispatchCodexTurn>[1]['body']

function compactionRefusal(method: string): CodexAppServerRequestError {
  return new CodexAppServerRequestError(method, -32603, 'cannot steer a compact turn', undefined, {
    message: 'cannot steer a compact turn',
    codexErrorInfo: { activeTurnNotSteerable: { turnKind: 'compact' } }
  })
}

function compactingHost() {
  const activeTurnIds = new Set(['compact-turn'])
  const turnOpenWaits = createCodexTurnOpenWaits()
  const methods: string[] = []
  const request = vi.fn(async (method: string) => {
    methods.push(method)
    if (activeTurnIds.has('compact-turn')) {
      throw compactionRefusal(method)
    }
    return { turn: { id: 'next-turn' } }
  })
  const host: CodexTurnHost = {
    threadId: 'thread',
    options: new Map(),
    dispatchEchoes: createCodexDispatchEchoes(),
    connection: { request },
    activeTurnIds,
    turnOpenWaits
  }
  const endCompaction = (): void => {
    activeTurnIds.delete('compact-turn')
    turnOpenWaits.observe('thread', 'turn/completed', { turn: { id: 'compact-turn' } })
  }
  const exitChild = (): void => {
    turnOpenWaits.releaseAll()
    host.ended = true
  }
  return { host, methods, endCompaction, exitChild }
}

describe('sending while a Codex compaction turn runs', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['manual', 'within a user turn'])(
    'waits for compaction (%s) before starting once',
    async (kind) => {
      vi.useFakeTimers()
      const { host, methods, endCompaction } = compactingHost()
      const before: string[] = []
      if (kind === 'within a user turn') {
        host.admittedProgram = { turnId: 'compact-turn', program: 'standard' }
        before.push('turn/steer')
      }
      const sent = dispatchCodexTurn(
        host,
        { body, clientMessageId: 'msg', sessionId: 'chat' },
        undefined
      )
      const settled = sent.then(
        () => true,
        () => true
      )
      await vi.advanceTimersByTimeAsync(CODEX_TURN_OPEN_WAIT_MS * 10)
      expect(await Promise.race([settled, Promise.resolve(false)])).toBe(false)
      expect(methods).toEqual(before)

      endCompaction()

      await expect(sent).resolves.toMatchObject({ state: 'admitted' })
      expect(methods).toEqual([...before, 'turn/start'])
    }
  )

  it('withdraws the send when Stop interrupts the compaction', async () => {
    vi.useFakeTimers()
    const { host, methods, endCompaction } = compactingHost()
    const stop = new AbortController()
    const sent = dispatchCodexTurn(
      host,
      { body, clientMessageId: 'msg', sessionId: 'chat', signal: stop.signal },
      undefined
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(methods).toEqual([])

    // Stop aborts handed-over sends before its interrupt ends the compaction turn.
    stop.abort()
    endCompaction()

    const withdrawn = await sent.catch((error: unknown) => error)
    expect(withdrawn).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    expect(withdrawn).toMatchObject({
      outcome: { state: 'rejected', rejection: { kind: 'cancelled' } }
    })
    expect(methods).toEqual([])
  })

  it('withdraws the send when the child exits mid-compaction', async () => {
    vi.useFakeTimers()
    const { host, methods, exitChild } = compactingHost()
    const sent = dispatchCodexTurn(
      host,
      { body, clientMessageId: 'msg', sessionId: 'chat', isCurrent: () => !host.ended },
      undefined
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(methods).toEqual([])

    exitChild()

    const withdrawn = await sent.catch((error: unknown) => error)
    expect(withdrawn).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    expect(withdrawn).toMatchObject({
      outcome: { state: 'rejected', rejection: { kind: 'providerExited' } }
    })
    expect(methods).toEqual([])
  })
})
