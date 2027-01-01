import { describe, expect, it } from 'vitest'
import { codexProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { toCodexAppServerResponseError } from '../../app-server/codex-app-server-request-error'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../../app-server/codex-app-server-connection-types'
import { CodexStructuredSessionAdapter } from '../session-lifecycle/codex-structured-session-adapter'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import {
  prepareCodexRewind,
  recoverCodexRewind,
  rewindCodexSession
} from './codex-structured-rewind'
import { chat, SESSION, THREAD } from './codex-thread-catch-up-contract-test-fixture'

function createSession(status: unknown): CodexSession {
  let turns = ['turn-2', 'turn-1']
  const request: CodexAppServerConnection['request'] = async (method, params) => {
    if (method === 'thread/read') {
      return {
        thread: {
          id: 'thread-1',
          historyMode: 'paginated',
          status
        }
      }
    }
    if (method === 'thread/turns/list') {
      return {
        data: turns.map((id) => ({ id })),
        nextCursor: null
      }
    }
    if (method === 'thread/revert') {
      const before =
        typeof params === 'object' && params !== null && 'beforeTurnId' in params
          ? params.beforeTurnId
          : undefined
      const idx = typeof before === 'string' ? turns.indexOf(before) : -1
      if (idx !== -1) {
        turns = turns.slice(idx + 1)
      }
      return {
        thread: {
          id: 'thread-1',
          status
        }
      }
    }
    throw new Error(`unexpected method ${method}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rewind reads only these session fields.
  return {
    threadId: 'thread-1',
    fence: 1,
    ended: false,
    historyMode: 'paginated',
    activeTurnIds: new Set<string>(),
    dispatchPending: false,
    connection: { request }
  } as unknown as CodexSession
}

describe('Codex structured rewind preflight', () => {
  it.each([
    { label: 'active', status: { type: 'active', activeFlags: [] } },
    { label: 'notLoaded', status: { type: 'notLoaded' } }
  ])('refuses rewind as busy when thread status is $label', async ({ status }) => {
    const session = createSession(status)

    expect(await prepareCodexRewind(session, { fence: 1, beforeTurnId: 'turn-2' })).toEqual({
      ok: false,
      reason: 'busy'
    })
    expect(await rewindCodexSession(session, { fence: 1, beforeTurnId: 'turn-2' })).toEqual({
      ok: false,
      reason: 'busy'
    })
    expect(
      await recoverCodexRewind(session, {
        fence: 1,
        threadId: 'thread-1',
        beforeTurnId: 'turn-2',
        keptTurnId: 'turn-1'
      })
    ).toEqual({ ok: false, reason: 'busy' })
  })
})

describe('Codex exact no-active-turn refusal recovery on Stop', () => {
  async function openDedicatedChat(
    interruptBehavior: string | ((handlers: CodexAppServerConnectionHandlers) => Promise<unknown>)
  ) {
    const c = await chat({ now: 1_700_000_000_000 })
    let handlers: CodexAppServerConnectionHandlers = {}
    const adapter = new CodexStructuredSessionAdapter({
      resolveLaunch: async () => ({
        command: 'codex',
        args: ['app-server'],
        cwd: c.root,
        codexHome: null,
        resumeThreadId: null
      }),
      readProcessStartTime: async () => 1,
      mintAcquisitionGeneration: () => 'g1',
      openConnection: async (_launch, h) => {
        handlers = h ?? {}
        return {
          pid: 42,
          closed: false,
          request: async (method) => {
            if (method === 'initialize') {
              return { userAgent: 'codex-cli 0.167.0' }
            }
            if (method === 'thread/start') {
              return { thread: { id: THREAD, historyMode: 'paginated', status: { type: 'idle' } } }
            }
            if (method === 'thread/read') {
              return {
                thread: {
                  id: THREAD,
                  historyMode: 'paginated',
                  status: { type: 'systemError' }
                }
              }
            }
            if (method === 'thread/turns/list') {
              return { data: [{ id: 'turn-1' }], nextCursor: null }
            }
            if (method === 'turn/start') {
              return { turn: { id: 'turn-opening' } }
            }
            if (method === 'turn/interrupt') {
              if (typeof interruptBehavior === 'function') {
                return await interruptBehavior(handlers)
              }
              throw toCodexAppServerResponseError(method, {
                code: -32600,
                message: interruptBehavior
              })
            }
            return {}
          },
          notify: () => {},
          respond: () => true,
          respondWithError: () => {},
          close: async () => true
        }
      }
    })
    await adapter.acquire({
      identity: {
        sessionId: SESSION,
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'codex',
        providerHandle: codexProviderHandle(THREAD)
      },
      fence: 1,
      spawnToken: 'spawn-1',
      events: c.deferred.sink
    })
    await adapter.open({
      sessionId: SESSION,
      fence: 1,
      acquisitionGeneration: 'g1',
      signal: new AbortController().signal
    })
    const turnRows = async () => {
      await c.deferred.drained()
      return (await readTestJournalItems(c.journal)).flatMap(({ body }) =>
        body.kind === 'turn' ? [body] : []
      )
    }
    return { c, adapter, handlers, turnRows }
  }

  it('settles an orphaned active turn on exact refusal, unblocks Rewind, and stays idempotent on late turn/completed', async () => {
    const { adapter, handlers, turnRows } = await openDedicatedChat('no active turn to interrupt')

    handlers.onNotification?.('turn/started', { threadId: THREAD, turn: { id: 'turn-1' } })
    // Terminal error without turn/completed leaves the turn open (PR #23682).
    handlers.onNotification?.('error', {
      threadId: THREAD,
      turnId: 'turn-1',
      willRetry: false,
      error: { message: 'stream disconnected' }
    })
    expect(await turnRows()).toMatchObject([{ turnId: 'turn-1', state: 'running' }])
    expect(
      await adapter.prepareRewind({ sessionId: SESSION, fence: 1, beforeTurnId: 'turn-1' })
    ).toEqual({ ok: false, reason: 'busy' })

    // Stop receives Codex's exact refusal and settles the orphaned turn through the normal path.
    await adapter.cancelTurn({ sessionId: SESSION, fence: 1 })
    expect(await turnRows()).toMatchObject([{ turnId: 'turn-1', state: 'interrupted' }])
    expect(
      await adapter.prepareRewind({ sessionId: SESSION, fence: 1, beforeTurnId: 'turn-1' })
    ).toEqual({
      ok: true,
      revert: { threadId: THREAD, beforeTurnId: 'turn-1', keptTurnId: null }
    })

    // A late real turn/completed for the same turn remains idempotent.
    handlers.onNotification?.('turn/completed', {
      threadId: THREAD,
      turn: { id: 'turn-1', status: 'failed', error: { message: 'stream disconnected' } }
    })
    expect(await turnRows()).toHaveLength(1)
    expect(await turnRows()).toMatchObject([{ turnId: 'turn-1', state: 'interrupted' }])
    expect(
      await adapter.prepareRewind({ sessionId: SESSION, fence: 1, beforeTurnId: 'turn-1' })
    ).toMatchObject({ ok: true })
  })

  it.each([
    ['no longer accepting interrupts', 'no longer accepting interrupts'],
    ['generic -32600 refusal', 'invalid request']
  ])('does not settle an active turn on %s', async (_label, message) => {
    const { adapter, handlers, turnRows } = await openDedicatedChat(message)

    handlers.onNotification?.('turn/started', { threadId: THREAD, turn: { id: 'turn-1' } })
    await adapter.cancelTurn({ sessionId: SESSION, fence: 1 })

    expect(await turnRows()).toMatchObject([{ turnId: 'turn-1', state: 'running' }])
    expect(
      await adapter.prepareRewind({ sessionId: SESSION, fence: 1, beforeTurnId: 'turn-1' })
    ).toEqual({ ok: false, reason: 'busy' })
  })

  it('does not settle a newer active turn when an older turn interrupt receives exact refusal', async () => {
    const { adapter, handlers, turnRows } = await openDedicatedChat('no active turn to interrupt')

    handlers.onNotification?.('turn/started', { threadId: THREAD, turn: { id: 'turn-2' } })
    await adapter.interruptTurn({ sessionId: SESSION, fence: 1, turnId: 'turn-1' })

    expect(await turnRows()).toMatchObject([{ turnId: 'turn-2', state: 'running' }])
    expect(
      await adapter.prepareRewind({ sessionId: SESSION, fence: 1, beforeTurnId: 'turn-1' })
    ).toEqual({ ok: false, reason: 'busy' })
  })

  it('does not synthesize turn/completed when turn/started arrives while awaiting exact refusal for an opening turn', async () => {
    const outcomes: string[] = []
    const { adapter, turnRows } = await openDedicatedChat(async (h) => {
      if (outcomes.length === 0) {
        outcomes.push('refused')
        // turn/started arrives before the refusal promise rejects, so activeTurnIds has the turn on catch.
        h.onNotification?.('turn/started', { threadId: THREAD, turn: { id: 'turn-opening' } })
        throw toCodexAppServerResponseError('turn/interrupt', {
          code: -32600,
          message: 'no active turn to interrupt'
        })
      }
      outcomes.push('accepted')
      return {}
    })

    await adapter.dispatch({
      sessionId: SESSION,
      fence: 1,
      clientMessageId: 'msg-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
    })

    const cancel = await adapter.cancelTurn({ sessionId: SESSION, fence: 1 })
    expect(outcomes).toEqual(['refused', 'accepted'])
    expect(cancel).toMatchObject({ cancelled: true, turnId: 'turn-opening' })
    expect(await turnRows()).toMatchObject([{ turnId: 'turn-opening', state: 'running' }])
  })
})
