import { structuredAgentSessionSendBody } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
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

describe('native audio delivery', () => {
  const recording = {
    body: structuredAgentSessionSendBody(
      '',
      [],
      [],
      'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQIAAAAAAA=='
    ),
    clientMessageId: 'voice',
    sessionId: 'chat'
  }

  it('rejects a steer when the selected model differs from the running one', async () => {
    const { host, methods } = compactingHost()
    host.options.set('model', 'voice')
    host.activeTurnModels = new Map([['compact-turn', 'text']])
    await expect(dispatchCodexTurn(host, recording, undefined)).rejects.toBeInstanceOf(
      StructuredAgentSessionInputNotAdmitted
    )
    expect(methods).toEqual([])
  })

  it.each([true, false])(
    'checks model/list before a new turn, supports audio = %s',
    async (supported) => {
      const { host, endCompaction } = compactingHost()
      endCompaction()
      host.options.set('model', 'voice')
      const request = vi.fn(async (method: string) =>
        method === 'model/list'
          ? {
              data: [
                {
                  id: 'voice',
                  model: 'voice',
                  displayName: 'Voice',
                  inputModalities: supported ? ['audio'] : ['text']
                }
              ],
              nextCursor: null
            }
          : { turn: { id: 'new' } }
      )
      host.connection = { request }
      const result = dispatchCodexTurn(host, recording, undefined)
      await (supported
        ? result
        : expect(result).rejects.toBeInstanceOf(StructuredAgentSessionInputNotAdmitted))
      expect(request.mock.calls.map(([method]) => method)).toEqual(
        supported ? ['model/list', 'turn/start'] : ['model/list']
      )
    }
  )
})

describe('sending while a Codex compaction turn runs', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts the turn once compaction ends, however long it runs', async () => {
    vi.useFakeTimers()
    const { host, methods, endCompaction } = compactingHost()
    const sent = dispatchCodexTurn(
      host,
      { body, clientMessageId: 'msg', sessionId: 'chat' },
      undefined
    )
    await vi.advanceTimersByTimeAsync(CODEX_TURN_OPEN_WAIT_MS * 10)
    expect(methods).toEqual(['turn/steer'])

    endCompaction()

    await expect(sent).resolves.toMatchObject({ state: 'admitted' })
    expect(methods).toEqual(['turn/steer', 'turn/start'])
  })

  it('withdraws the send when Stop interrupts the compaction', async () => {
    const { host, methods, endCompaction } = compactingHost()
    const stop = new AbortController()
    const sent = dispatchCodexTurn(
      host,
      { body, clientMessageId: 'msg', sessionId: 'chat', signal: stop.signal },
      undefined
    )
    await vi.waitFor(() => expect(methods).toEqual(['turn/steer']))

    // Stop aborts handed-over sends before its interrupt ends the compaction turn.
    stop.abort()
    endCompaction()

    const withdrawn = await sent.catch((error: unknown) => error)
    expect(withdrawn).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    expect(withdrawn).toMatchObject({
      outcome: { state: 'rejected', rejection: { kind: 'cancelled' } }
    })
    expect(methods).toEqual(['turn/steer'])
  })

  it('withdraws the send when the child exits mid-compaction', async () => {
    const { host, methods, exitChild } = compactingHost()
    const sent = dispatchCodexTurn(
      host,
      { body, clientMessageId: 'msg', sessionId: 'chat', isCurrent: () => !host.ended },
      undefined
    )
    await vi.waitFor(() => expect(methods).toEqual(['turn/steer']))

    exitChild()

    const withdrawn = await sent.catch((error: unknown) => error)
    expect(withdrawn).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    expect(withdrawn).toMatchObject({
      outcome: { state: 'rejected', rejection: { kind: 'providerExited' } }
    })
    expect(methods).toEqual(['turn/steer'])
  })
})
