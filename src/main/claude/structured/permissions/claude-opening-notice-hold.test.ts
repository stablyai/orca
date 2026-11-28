import { setImmediate } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { dispatchClaudeMessage } from '../launch/claude-structured-message-options'
import { adoptClaudeLaunchRootInit } from './claude-permission-startup'
import { journalClaudeSessionPermissionNotice } from './claude-full-access-refusal-notice'
import { readClaudeEarlierRefusalNotice } from './claude-permission-notice-history'
import { holdClaudeOpeningNotice } from './claude-opening-notice-hold'
import {
  cutClaudePermissionDispatch,
  releaseClaudeOpeningNoticeUnsent
} from './claude-opening-notice-release'
import { leaveClaudePlanModeOnApproval } from './claude-plan-approval-mode'
import {
  acquirePermissionTestSession,
  CLAUDE_TEST_SENT as SENT
} from './__tests__/claude-permission-acquisition.test-fixture'
import {
  finishPermissionCatchUp,
  openPermissionTestSession,
  permissionTestSession,
  savedNotice
} from './__tests__/claude-permission.test-fixture'

// A child started for a send holds its first Approve for me warning until a send is admitted on
// it, or the host settles that opening send unsent, so the warning sits below the prompt it explains.
const SETTINGS_OFF = { effective: { disableAutoMode: 'disable' } }
const WARNING =
  "Claude's settings turn off Approve for me (disableAutoMode), so Claude uses Ask for approval instead."
const PROMPT = '[host placed the prompt]'
const OPENING = 'opening-send'

/** Settings already settled at open, unless the case answers them itself. */
async function openedAuto(startedFor: string | undefined, settings?: () => Promise<unknown>) {
  const acquired = await acquirePermissionTestSession({
    permissionMode: 'auto',
    newestItemId: async () => ({ itemId: null, greatestTimedId: null }),
    settings: settings ?? (async () => SETTINGS_OFF),
    ...(startedFor === undefined ? {} : { startedFor })
  })
  acquired.bind()
  await acquired.open()
  if (!settings) {
    await acquired.session.startupSettings
  }
  const { session, sessions } = acquired
  const exact = [session.fence, session.acquisitionGeneration] as const
  return {
    ...acquired,
    /** The host placed this prompt before it calls the adapter, as its handover does. */
    send: (
      clientMessageId: string,
      extra: Partial<Parameters<typeof dispatchClaudeMessage>[1]> = {}
    ) => {
      acquired.rows.push(PROMPT)
      return dispatchClaudeMessage(
        session,
        {
          sessionId: 'session',
          clientMessageId,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
          fence: session.fence,
          ...extra
        },
        undefined
      )
    },
    unsent: (clientMessageId: string, generation: string = exact[1]) =>
      releaseClaudeOpeningNoticeUnsent(sessions)('session', exact[0], generation, clientMessageId),
    cut: (revoked: boolean) =>
      cutClaudePermissionDispatch(sessions)('session', exact[0], exact[1], revoked)
  }
}

it('posts a settled warning held through open, settings and a root frame below its prompt', async () => {
  const chat = await openedAuto(OPENING)
  chat.init()
  await setImmediate()
  expect(chat.rows).toEqual([])
  // A withheld warning moves no dedupe: its id, count and clock stay as they were.
  expect(chat.session.fullAccessRefusalNoticeId).toBeUndefined()
  expect(chat.session.fullAccessRefusalNotices).toMatchObject({ count: 0 })
  expect(chat.session.fullAccessRefusalNotices?.after).toBeUndefined()

  expect(await chat.send(OPENING)).toMatchObject({ state: 'admitted' })
  expect(chat.rows).toEqual([PROMPT, WARNING, SENT])
})

it('releases at the admission of any send, not at a refused admission', async () => {
  const chat = await openedAuto(OPENING)
  const refused = chat.send('another-send', {
    admitFreshInput: async () => ({ kind: 'acquire', reason: 'permission' })
  })
  await expect(refused).rejects.toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
  expect(chat.rows).toEqual([PROMPT])

  expect(await chat.send('another-send')).toMatchObject({ state: 'admitted' })
  expect(chat.rows).toEqual([PROMPT, PROMPT, WARNING, SENT])
})

it('ends the hold at a Plan admission with no row; leaving Plan warns at once', async () => {
  const chat = await openedAuto(OPENING)
  await chat.send(OPENING, { executionOptions: { interactionMode: 'plan' } })
  chat.frame({ type: 'system', subtype: 'status', permissionMode: 'plan' })
  expect(chat.rows).toEqual([PROMPT, SENT])

  leaveClaudePlanModeOnApproval(chat.session, { toolName: 'ExitPlanMode' }, { behavior: 'allow' })
  await setImmediate()
  chat.frame({ type: 'system', subtype: 'status', permissionMode: 'default' })
  expect(chat.rows).toEqual([PROMPT, SENT, WARNING])
})

it('posts a thread warning when only the exact opening send is settled unsent', async () => {
  const chat = await openedAuto(OPENING)
  chat.unsent('a-later-send')
  chat.unsent(OPENING, 'an-earlier-generation')
  expect(chat.rows).toEqual([])

  chat.unsent(OPENING)
  expect(chat.rows).toEqual([WARNING])
  expect(chat.session.openingNotice).toBeUndefined()
})

it('claims late settings at once after the hold ended with nothing due', async () => {
  const settings = Promise.withResolvers<unknown>()
  const chat = await openedAuto(OPENING, () => settings.promise)
  chat.unsent(OPENING)
  expect(chat.rows).toEqual([])

  settings.resolve(SETTINGS_OFF)
  await setImmediate()
  expect(chat.rows).toEqual([WARNING])
})

it('owes a release under a temporary cut to its lift, and drops it on a permanent end', async () => {
  const kept = await openedAuto(OPENING)
  kept.cut(true)
  kept.cut(true)
  kept.unsent(OPENING)
  kept.cut(false)
  expect(kept.rows).toEqual([])
  kept.cut(false)
  expect(kept.rows).toEqual([WARNING])
  kept.cut(true)
  kept.cut(false)
  expect(kept.rows).toEqual([WARNING])

  const ended = await openedAuto(OPENING)
  ended.cut(true)
  ended.unsent(OPENING)
  ended.session.permissionDispatchRevoked = true
  ended.cut(false)
  expect(ended.session.openingNotice).toBeUndefined()
  expect(ended.rows).toEqual([])
})

it('keeps an idle open without an opening send immediate', async () => {
  const chat = await openedAuto(undefined)
  expect(chat.rows).toEqual([WARNING])
})

it('never holds a positive recovery or the unconfirmed Full access warning', async () => {
  const recovered = permissionTestSession('auto')
  adoptClaudeLaunchRootInit(recovered.session, { permissionMode: 'auto' })
  await openPermissionTestSession(recovered.session, 'default')
  await readClaudeEarlierRefusalNotice(
    recovered.session,
    { newestItemId: async () => savedNotice('auto-settings:ask') },
    () => {}
  )
  holdClaudeOpeningNotice(recovered.session, OPENING)
  finishPermissionCatchUp(recovered.session)
  expect(recovered.rows).toEqual(['Claude uses Approve for me again.'])

  const fullAccess = permissionTestSession('bypassPermissions')
  holdClaudeOpeningNotice(fullAccess.session, OPENING)
  fullAccess.session.initialization.startup.open()
  journalClaudeSessionPermissionNotice(
    fullAccess.session,
    AGENT_JOURNAL_THREAD_SCOPE,
    'unconfirmed'
  )
  expect(fullAccess.rows).toEqual([
    "Full access is off, and Claude hasn't confirmed which approval mode it uses."
  ])
})
