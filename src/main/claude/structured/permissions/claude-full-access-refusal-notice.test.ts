import { setImmediate } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { ClaudeControlRequestTimeoutError } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { applyClaudeMessageOptions } from '../launch/claude-structured-message-options'
import { applyLive } from '../../relay/claude-kept-permission'
import {
  claimClaudePermissionModeRequest,
  setClaudeAllowedPermissionMode
} from './claude-permission-mode-ladder'
import {
  ClaudePermissionNoticeDedupe,
  MAX_ANNOUNCED_PERMISSION_NOTICES
} from './claude-full-access-refusal-notice'
import { acquireFullAccessPermissionTestSession } from './__tests__/claude-permission-acquisition.test-fixture'
import {
  finishPermissionCatchUp,
  openPermissionTestSession,
  permissionTestSession
} from './__tests__/claude-permission.test-fixture'

const UNCONFIRMED = "Full access is off, and Claude hasn't confirmed which approval mode it uses."
const BYPASS_AUTO_WARNING =
  "Claude's settings turn off Full access (permissions.disableBypassPermissionsMode), so Claude uses Approve for me instead."
const AUTO_SETTINGS_WARNING =
  "Claude's settings turn off Approve for me (disableAutoMode), so Claude uses Ask for approval instead."

const unanswered = (mode: string) =>
  mode === 'auto'
    ? Promise.reject(new ClaudeControlRequestTimeoutError('set_permission_mode'))
    : Promise.resolve()

it('posts no idle-open warning for refused Approve for me or Full access until a turn is admitted', async () => {
  const auto = permissionTestSession('auto')
  await openPermissionTestSession(auto.session, 'default', async () => ({
    effective: { disableAutoMode: 'disable' }
  }))
  await auto.session.startupSettings
  auto.frame('init', 'default')
  finishPermissionCatchUp(auto.session)
  await setImmediate()
  expect(auto.rows).toEqual([])

  auto.admitTurn()
  expect(auto.rows).toEqual([AUTO_SETTINGS_WARNING])

  const bypass = permissionTestSession('bypassPermissions')
  await openPermissionTestSession(bypass.session, 'default', async () => ({
    effective: { permissions: { disableBypassPermissionsMode: 'disable' } }
  }))
  await bypass.session.startupSettings
  bypass.frame('init', 'default')
  finishPermissionCatchUp(bypass.session)
  await setImmediate()
  expect(bypass.writes).toEqual(['default', 'auto'])
  expect(bypass.rows).toEqual([])

  bypass.admitTurn()
  expect(bypass.rows).toEqual([BYPASS_AUTO_WARNING])
})

it('posts no restart-recovery row when a chat opens in its chosen mode', async () => {
  const dedupe = new ClaudePermissionNoticeDedupe()
  dedupe.record('provider-session', 'auto-settings:ask')
  const { session, rows, writes, frame, admitTurn } = permissionTestSession('auto', undefined, {
    dedupe
  })
  await openPermissionTestSession(session, 'auto')
  await session.startupSettings
  finishPermissionCatchUp(session)
  frame('init', 'auto')
  admitTurn()
  frame('status', 'auto')

  expect(rows).toEqual([])
  expect(writes).toEqual([])
  // Recovering clears the in-memory dedupe so a later refusal in the same process can warn again.
  expect(dedupe.get('provider-session')).toBeUndefined()
})

it('dedupes the same fallback across turns and resumes in one process, and repeats after a fresh adapter restart', async () => {
  const dedupe = new ClaudePermissionNoticeDedupe()
  const first = permissionTestSession('auto', undefined, { dedupe })
  await openPermissionTestSession(first.session, 'default', async () => ({
    effective: { disableAutoMode: 'disable' }
  }))
  await first.session.startupSettings
  first.frame('init', 'default')
  finishPermissionCatchUp(first.session)
  first.admitTurn()
  first.admitTurn()
  expect(first.rows).toEqual([AUTO_SETTINGS_WARNING])

  // Resuming the same native session in the same adapter process does not repeat the same warning.
  const resumed = permissionTestSession('auto', undefined, { dedupe })
  await openPermissionTestSession(resumed.session, 'default', async () => ({
    effective: { disableAutoMode: 'disable' }
  }))
  await resumed.session.startupSettings
  resumed.frame('init', 'default')
  finishPermissionCatchUp(resumed.session)
  resumed.admitTurn()
  expect(resumed.rows).toEqual([])

  // A fresh adapter (process restart) has empty in-memory dedupe, so a still-blocked launch warns again.
  const restarted = permissionTestSession('auto', undefined, {
    dedupe: new ClaudePermissionNoticeDedupe()
  })
  await openPermissionTestSession(restarted.session, 'default', async () => ({
    effective: { disableAutoMode: 'disable' }
  }))
  await restarted.session.startupSettings
  restarted.frame('init', 'default')
  finishPermissionCatchUp(restarted.session)
  expect(restarted.rows).toEqual([])
  restarted.admitTurn()
  expect(restarted.rows).toEqual([AUTO_SETTINGS_WARNING])
})

it('bounds in-memory dedupe to 1,000 entries and evicts oldest first', () => {
  const dedupe = new ClaudePermissionNoticeDedupe()
  for (let i = 0; i < MAX_ANNOUNCED_PERMISSION_NOTICES + 5; i += 1) {
    dedupe.record(`session-${i}`, 'auto-settings:ask')
  }
  expect(dedupe.size).toBe(MAX_ANNOUNCED_PERMISSION_NOTICES)
  expect(dedupe.get('session-0')).toBeUndefined()
  expect(dedupe.get('session-4')).toBeUndefined()
  expect(dedupe.get('session-5')).toBe('auto-settings:ask')
  expect(dedupe.get(`session-${MAX_ANNOUNCED_PERMISSION_NOTICES + 4}`)).toBe('auto-settings:ask')

  dedupe.clear()
  expect(dedupe.size).toBe(0)
})

it('posts the independent truthful Full-access unknown-mode warning when Ask answers and Auto is unanswered, then replaces it once confirmed', async () => {
  let attempt = 0
  const { session, rows, writes, admitTurn } = permissionTestSession(
    'bypassPermissions',
    async (mode) => {
      if (mode === 'auto' && ++attempt === 1) {
        throw new ClaudeControlRequestTimeoutError('set_permission_mode')
      }
    }
  )
  await openPermissionTestSession(session, 'default', async () => ({
    effective: { permissions: { disableBypassPermissionsMode: 'disable' } }
  }))
  await session.startupSettings
  finishPermissionCatchUp(session)

  await applyClaudeMessageOptions(session, {}, undefined)
  // Still before turn admission: no premature warning.
  expect(rows).toEqual([])
  expect(writes).toEqual(['default', 'auto'])
  expect(session.appliedInputOptions.get('buildPermissionMode')).toBeUndefined()

  admitTurn()
  expect(rows).toEqual([UNCONFIRMED])

  // Once a later retry confirms Auto, the confirmed warning row is posted.
  session.autoUnsettled = { kind: 'time', retryAt: 0 }
  await applyClaudeMessageOptions(session, {}, undefined)
  expect(writes).toEqual(['default', 'auto', 'default', 'auto'])
  expect(session.appliedInputOptions.get('buildPermissionMode')).toBe('auto')
  expect(rows).toEqual([UNCONFIRMED, BYPASS_AUTO_WARNING])
})

it('preserves Full access startup decisions when initialize and root disagree', async () => {
  const { session, rows, writes, frame, admitTurn } = permissionTestSession('bypassPermissions')
  await openPermissionTestSession(session, 'bypassPermissions')
  frame('init', 'default')
  finishPermissionCatchUp(session)
  await applyClaudeMessageOptions(session, {}, undefined)
  admitTurn()

  expect(session.firstRootInit?.permissionMode).toBe('bypassPermissions')
  expect(session.actualFirstRootInit?.permissionMode).toBe('default')
  expect(rows).toEqual([])
  expect(writes).toEqual([])
})

it.each([
  {
    outcome: 'open',
    initDuringOpen: false,
    sent: ['default', 'auto'],
    warnedAfterTurn: [UNCONFIRMED]
  },
  {
    outcome: 'open',
    initDuringOpen: true,
    sent: ['default', 'auto'],
    warnedAfterTurn: [UNCONFIRMED]
  },
  { outcome: 'plan', initDuringOpen: false, sent: ['plan'], warnedAfterTurn: [] },
  { outcome: 'close', initDuringOpen: false, sent: [], warnedAfterTurn: [] }
])(
  'leaves a root init seen before open to open with zero history reads: $outcome (init during open $initDuringOpen)',
  async ({ outcome, initDuringOpen, sent, warnedAfterTurn }) => {
    const historyGate = Promise.withResolvers<null>()
    const { session, rows, writes, init, bind, open, cancel } =
      await acquireFullAccessPermissionTestSession(unanswered, {
        historyOrigin: () => historyGate.promise
      })
    if (!initDuringOpen) {
      init()
    }
    bind()
    const opened = open()
    await setImmediate()
    if (initDuringOpen) {
      init()
    }
    expect(writes).toEqual([])
    const plan =
      outcome === 'plan'
        ? applyClaudeMessageOptions(session, { interactionMode: 'plan' }, undefined)
        : undefined
    if (outcome === 'close') {
      cancel()
    }
    historyGate.resolve(null)
    await opened.catch(() => {})
    await plan
    await setImmediate()

    expect(writes).toEqual(sent)
    // Never emits on idle open even when Full access fallback ran and ended unconfirmed.
    expect(rows).toEqual([])

    if (outcome !== 'close') {
      session.translator?.handle({
        type: 'message',
        sessionId: 'session',
        startsTurn: true,
        clientMessageId: 'msg-1',
        message: {
          type: 'user',
          uuid: 'sent-1',
          parent_tool_use_id: null,
          session_id: session.providerSessionId,
          message: { role: 'user', content: [{ type: 'text', text: 'prompt-1' }] }
        }
      })
    }
    expect(rows).toEqual(warnedAfterTurn)
  }
)

it('posts no warning when delivery retires before acknowledgement', async () => {
  const acknowledged = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const { session, rows, admitTurn } = permissionTestSession('auto', () => {
    started.resolve()
    return acknowledged.promise
  })
  await openPermissionTestSession(session, 'auto')
  finishPermissionCatchUp(session)
  admitTurn()
  const build = applyClaudeMessageOptions(session, { interactionMode: 'default' }, undefined)
  await Promise.race([started.promise, build])
  session.delivery.dispose()

  acknowledged.resolve()
  await build
  expect(rows).toEqual([])
})

it('warns anew in the same live child after confirmed recovery clears both adapter and per-session notice state', async () => {
  let allowBypass = false
  const dedupe = new ClaudePermissionNoticeDedupe()
  const { session, rows, admitTurn } = permissionTestSession(
    'bypassPermissions',
    async (mode) => {
      if (mode === 'bypassPermissions' && !allowBypass) {
        throw Object.assign(new Error('bypassPermissions because it is disabled by settings'), {
          cause: { errorCode: 'bypass_disabled' }
        })
      }
      if (mode === 'auto') {
        throw new ClaudeControlRequestTimeoutError('set_permission_mode')
      }
    },
    { dedupe }
  )
  await openPermissionTestSession(session, 'bypassPermissions', async () => ({
    effective: { permissions: { disableBypassPermissionsMode: 'disable' } }
  }))
  await session.startupSettings
  finishPermissionCatchUp(session)

  await applyClaudeMessageOptions(session, {}, undefined)
  expect(rows).toEqual([])
  admitTurn()
  expect(rows).toEqual([UNCONFIRMED])
  expect(dedupe.get('provider-session')).toBe('running:unconfirmed')
  expect(session.fullAccessRefusalNoticeId).toBe('running:unconfirmed')

  // Confirmed recovery in the same live child clears both adapter dedupe and per-session notice ID.
  allowBypass = true
  session.bypassDisabled = false
  expect(await setClaudeAllowedPermissionMode(session, 'bypassPermissions')).toBe(
    'bypassPermissions'
  )
  expect(dedupe.get('provider-session')).toBeUndefined()
  expect(session.fullAccessRefusalNoticeId).toBeUndefined()
  // No recovery row emitted.
  expect(rows).toEqual([UNCONFIRMED])

  // A subsequent identical unconfirmed refusal in the same live child is not suppressed.
  allowBypass = false
  session.bypassDisabled = true
  session.bypassAccepted = false
  session.appliedInputOptions.delete('buildPermissionMode')
  session.autoUnsettled = undefined
  await applyClaudeMessageOptions(session, {}, undefined)
  expect(rows).toEqual([UNCONFIRMED, UNCONFIRMED])
})

it('clears dedupe on admitted kept-bypass success so reattach can warn again, but not on failed or stale bypass', async () => {
  const dedupe = new ClaudePermissionNoticeDedupe()
  const startedOutsideWarning =
    "Claude didn't start this chat in Full access, so Claude uses Approve for me instead."
  let bypassBehavior: 'timeout' | 'deferred' | 'accept' = 'timeout'
  const deferredBypass = Promise.withResolvers<void>()
  const deferredStarted = Promise.withResolvers<void>()
  const first = permissionTestSession(
    'bypassPermissions',
    async (mode) => {
      if (mode === 'bypassPermissions') {
        if (bypassBehavior === 'timeout') {
          throw new ClaudeControlRequestTimeoutError('set_permission_mode')
        }
        if (bypassBehavior === 'deferred') {
          deferredStarted.resolve()
          await deferredBypass.promise
        }
      }
    },
    { dedupe }
  )
  Object.assign(first.session.connection, { kept: {} })
  await openPermissionTestSession(first.session, 'default')
  await first.session.startupSettings
  first.frame('init', 'default')
  finishPermissionCatchUp(first.session)
  await setImmediate()
  expect(first.rows).toEqual([])
  first.admitTurn()
  expect(first.rows).toEqual([startedOutsideWarning])
  expect(dedupe.get('provider-session')).toBe('started-outside:auto')
  expect(first.session.fullAccessRefusalNoticeId).toBe('started-outside:auto')

  const livePick = applyLive(new Map([['chat', first.session]]), () => undefined)
  // Failed/uncertain bypass does not clear dedupe evidence.
  await expect(
    livePick({ sessionId: 'chat', fence: first.session.fence, mode: 'full-access' })
  ).rejects.toBeInstanceOf(ClaudeControlRequestTimeoutError)
  expect(dedupe.get('provider-session')).toBe('started-outside:auto')
  expect(first.session.fullAccessRefusalNoticeId).toBe('started-outside:auto')

  // Superseded/stale bypass callback does not clear dedupe or mark bypass accepted.
  bypassBehavior = 'deferred'
  const stalePick = livePick({ sessionId: 'chat', fence: first.session.fence, mode: 'full-access' })
  await deferredStarted.promise
  claimClaudePermissionModeRequest(first.session)
  deferredBypass.resolve()
  await stalePick
  expect(first.session.bypassAccepted).not.toBe(true)
  expect(dedupe.get('provider-session')).toBe('started-outside:auto')
  expect(first.session.fullAccessRefusalNoticeId).toBe('started-outside:auto')

  // Admitted kept-bypass success clears both adapter dedupe and per-session notice ID with no recovery row.
  bypassBehavior = 'accept'
  await livePick({ sessionId: 'chat', fence: first.session.fence, mode: 'full-access' })
  expect(first.session.bypassAccepted).toBe(true)
  expect(dedupe.get('provider-session')).toBeUndefined()
  expect(first.session.fullAccessRefusalNoticeId).toBeUndefined()
  expect(first.rows).toEqual([startedOutsideWarning])

  // Reattaching the same native session in the same adapter process can warn again on a real turn.
  const reattached = permissionTestSession('bypassPermissions', undefined, { dedupe })
  await openPermissionTestSession(reattached.session, 'default')
  await reattached.session.startupSettings
  reattached.frame('init', 'default')
  finishPermissionCatchUp(reattached.session)
  await setImmediate()
  expect(reattached.rows).toEqual([])
  reattached.admitTurn()
  expect(reattached.rows).toEqual([startedOutsideWarning])
})
