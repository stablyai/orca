import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  ZcodeAppServerRequestError,
  ZcodeAppServerTimeoutError
} from '../app-server/zcode-app-server-errors'
import { asJsonRecord } from '../app-server/zcode-json-record'
import type { ZcodeStructuredSession } from './session-lifecycle/zcode-structured-session'
import {
  createTestSession,
  fakeConnection,
  fakeLaunch,
  modeSnapshot,
  openTestSession,
  PNG_1X1,
  readModeParam,
  userDispatch
} from './zcode-structured-session.test-fixture'

/** ZCode before 4.2: Plan is one of its modes, and no v4 method exists. */
function olderZcode(failSetMode: (mode: string) => Error | undefined = () => undefined) {
  let running = 'build'
  const sent: { mode: string; content: unknown; attachments: number }[] = []
  const rpc = fakeConnection((method, params) => {
    if (method === 'session/create' || method === 'session/setMode') {
      const mode = readModeParam(params) || 'build'
      const failure = method === 'session/setMode' ? failSetMode(mode) : undefined
      if (failure) {
        throw failure
      }
      running = mode
      return modeSnapshot('sess_older', running)
    }
    if (method.startsWith('v4/')) {
      throw new ZcodeAppServerRequestError(method, -32601, 'Method not found')
    }
    if (method === 'session/send') {
      const body = asJsonRecord(params)
      const attachments = Array.isArray(body?.attachments) ? body.attachments.length : 0
      sent.push({ mode: running, content: body?.content, attachments })
      return { messageId: `msg-${sent.length}` }
    }
    return {}
  })
  return { ...rpc, sent }
}

describe('ZCode before 4.2', () => {
  const inlineImage = {
    type: 'image-ref' as const,
    alt: 'inline.png',
    url: `data:image/png;base64,${PNG_1X1.toString('base64')}`
  }

  it.each(['ask', 'accept-edits', 'full-access'] as const)(
    'sends the first message of a chat that starts in Plan with %s',
    async (permissionMode) => {
      const older = olderZcode()
      const session = createTestSession(
        fakeLaunch({ initialInteractionMode: 'plan', permissionMode }),
        older.connection
      )
      await openTestSession(session, permissionMode)
      await session.applyPermissionMode(permissionMode)
      const outcome = await session.dispatch({
        ...userDispatch('c1', [{ type: 'text', text: 'Plan a change' }]),
        executionOptions: { interactionMode: 'plan' },
        admitFreshInput: async (enqueue) => enqueue(permissionMode, false)
      })
      expect(outcome).toMatchObject({ state: 'accepted' })
      expect(older.sent).toEqual([{ mode: 'plan', content: 'Plan a change', attachments: 0 }])
      // Reporting Ask here would contradict the saved pick in the Permissions menu.
      expect(session.runningPermissionMode).toBeUndefined()
    }
  )

  it('sends every message of a chat saved in Build, with instructions once and images', async () => {
    const older = olderZcode()
    const session = createTestSession(
      fakeLaunch({ permissionMode: 'ask', instructions: 'Review rules\n' }),
      older.connection
    )
    await openTestSession(session, 'ask')
    const send = (id: string, blocks: AgentJournalMessageItem['blocks']) =>
      session.dispatch({
        ...userDispatch(id, blocks),
        executionOptions: { interactionMode: 'default' },
        admitFreshInput: async (enqueue) => enqueue('ask', false)
      })
    expect(await send('c1', [{ type: 'text', text: 'First' }])).toMatchObject({ state: 'accepted' })
    expect(await send('c2', [{ type: 'text', text: 'Second' }, inlineImage])).toMatchObject({
      state: 'accepted'
    })
    expect(older.sent).toEqual([
      { mode: 'build', content: 'Review rules\nFirst', attachments: 0 },
      { mode: 'build', content: 'Second', attachments: 1 }
    ])
  })

  it.each(['v4/command', 'v4/attachment/begin'])(
    'never repeats a Plan message in Build when Plan is turned off while %s is refused',
    async (refused) => {
      let session!: ZcodeStructuredSession
      const { connection, calls } = fakeConnection((method) => {
        if (method === refused) {
          session.options.modes.adopt('build', false)
          throw new ZcodeAppServerRequestError(method, -32601, 'Method not found')
        }
        return { session: { sessionId: 's' }, settings: { permission: { mode: 'build' } } }
      })
      session = createTestSession(fakeLaunch({ permissionMode: 'ask' }), connection)
      await openTestSession(session, 'ask')
      session.options.modes.adopt('build', true)
      const outcome = await session.dispatch(
        userDispatch('c1', [
          { type: 'text', text: 'Only plan this' },
          ...(refused === 'v4/command' ? [] : [inlineImage])
        ])
      )
      expect(outcome.state).toBe('rejected')
      expect(calls.filter((c) => c.method === refused)).toHaveLength(1)
      expect(calls.some((c) => c.method === 'session/send')).toBe(false)
    }
  )

  it('applies Ask before sending when leaving Plan timed out and Full access was picked since', async () => {
    let timeOut = true
    const older = olderZcode((mode) =>
      mode === 'yolo' && timeOut
        ? new ZcodeAppServerTimeoutError('session/setMode', 15_000)
        : undefined
    )
    const session = createTestSession(
      fakeLaunch({ initialInteractionMode: 'plan', permissionMode: 'full-access' }),
      older.connection
    )
    await openTestSession(session, 'full-access')
    await expect(session.setOption('interactionMode', 'default')).rejects.toThrow(/timed out/i)
    const send = (id: string, interactionMode?: 'plan') =>
      session.dispatch({
        ...userDispatch(id, [{ type: 'text', text: id }]),
        ...(interactionMode ? { executionOptions: { interactionMode } } : {}),
        admitFreshInput: async (enqueue) => enqueue('ask', false)
      })
    // Full access may be running, so nothing goes out under Ask until a mode is confirmed.
    await expect(send('unconfirmed')).rejects.toMatchObject({ reason: 'permission' })
    timeOut = false
    await session.applyPermissionMode('full-access')
    await session.applyPermissionMode('ask')
    expect(await send('asking')).toMatchObject({ state: 'accepted' })
    expect(await send('planning', 'plan')).toMatchObject({ state: 'accepted' })
    expect(older.sent.map((message) => message.mode)).toEqual(['build', 'plan'])
  })

  it('sends in Plan again after a timed-out attempt to leave it', async () => {
    const older = olderZcode((mode) =>
      mode === 'yolo' ? new ZcodeAppServerTimeoutError('session/setMode', 15_000) : undefined
    )
    const session = createTestSession(
      fakeLaunch({ initialInteractionMode: 'plan', permissionMode: 'full-access' }),
      older.connection
    )
    await openTestSession(session, 'full-access')
    await expect(session.setOption('interactionMode', 'default')).rejects.toThrow(/timed out/i)
    const outcome = await session.dispatch({
      ...userDispatch('c1', [{ type: 'text', text: 'Plan it' }]),
      executionOptions: { interactionMode: 'plan' },
      admitFreshInput: async (enqueue) => enqueue('full-access', false)
    })
    expect(outcome).toMatchObject({ state: 'accepted' })
    expect(older.sent.map((message) => message.mode)).toEqual(['plan'])
  })
})
