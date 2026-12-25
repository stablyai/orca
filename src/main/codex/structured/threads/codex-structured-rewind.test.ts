import { describe, expect, it } from 'vitest'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import {
  prepareCodexRewind,
  recoverCodexRewind,
  rewindCodexSession
} from './codex-structured-rewind'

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
  it('admits prepare, rewind, and recovery when a failed turn leaves status in systemError', async () => {
    const session = createSession({ type: 'systemError' })

    expect(await prepareCodexRewind(session, { fence: 1, beforeTurnId: 'turn-2' })).toEqual({
      ok: true,
      revert: { threadId: 'thread-1', beforeTurnId: 'turn-2', keptTurnId: 'turn-1' }
    })
    expect(await rewindCodexSession(session, { fence: 1, beforeTurnId: 'turn-2' })).toEqual({
      ok: true
    })
    expect(
      await recoverCodexRewind(session, {
        fence: 1,
        threadId: 'thread-1',
        beforeTurnId: 'turn-2',
        keptTurnId: 'turn-1'
      })
    ).toEqual({ ok: true })
  })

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

  it('rejects malformed non-object thread status as invalid provider response', async () => {
    const session = createSession(null)

    await expect(prepareCodexRewind(session, { fence: 1, beforeTurnId: 'turn-2' })).rejects.toThrow(
      'agent_session_rewind:invalid-provider-response'
    )
  })
})
