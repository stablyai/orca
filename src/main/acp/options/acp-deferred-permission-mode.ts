import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { AcpOptionWriteBound } from './acp-session-option-write'
import {
  type AcpDeferredPermissionHooks,
  acpModeTakesLive,
  acpPermissionPickVersion,
  acpPermissionWritesSettled,
  acpRunningPermission,
  isAcpPermissionModeBusy,
  type LivePermissionSession,
  nextAcpPermissionPickVersion,
  queueAcpPermissionWrite,
  syncDeferredAcpCommandPermission
} from './acp-live-permission-mode'

export {
  acpDeferredPermissionHooks,
  type AcpDeferredPermissionHooks
} from './acp-live-permission-mode'

type DeferredPermission = {
  mode: AgentChatPermissionMode
  attempts: number
  settledTriggers: number
  timer: ReturnType<typeof setTimeout> | null
  waitAbort: AbortController | null
  hooks: AcpDeferredPermissionHooks
}

const DEFERRED_BASE_DELAY_MS = 5_000
const DEFERRED_SETTLED_DELAY_MS = 150
const DEFERRED_MAX_DELAY_MS = 30_000
const DEFERRED_MAX_ATTEMPTS = 6
const DEFERRED_MAX_SETTLED_TRIGGERS = 2

const deferredModes = new WeakMap<object, DeferredPermission>()

const isActiveDeferred = (session: LivePermissionSession, state: DeferredPermission): boolean =>
  deferredModes.get(session) === state && state.hooks.isLive?.() !== false

function finishConverged(session: LivePermissionSession, state: DeferredPermission): boolean {
  if (acpRunningPermission(session) !== state.mode) {
    return false
  }
  session.permission = state.mode
  clearDeferredAcpPermissionMode(session)
  state.hooks.onApplied?.()
  return true
}

export function clearDeferredAcpPermissionMode(session: LivePermissionSession): void {
  const state = deferredModes.get(session)
  if (!state) {
    return
  }
  if (state.timer) {
    clearTimeout(state.timer)
    state.timer = null
  }
  state.waitAbort?.abort()
  state.waitAbort = null
  deferredModes.delete(session)
}

export function hasDeferredAcpPermissionMode(
  session: LivePermissionSession,
  mode?: AgentChatPermissionChoice
): boolean {
  const state = deferredModes.get(session)
  return state !== undefined && (mode === undefined || state.mode === mode)
}

/** True when switching to `mode` requires a fresh process rather than an in-place deferred write. */
export function acpPermissionModeRequiresAcquisition(
  session: LivePermissionSession & { turns: { readonly running: boolean } },
  mode: AgentChatPermissionChoice
): boolean {
  return (
    !(
      !session.turns.running &&
      acpModeTakesLive(session, mode) &&
      hasDeferredAcpPermissionMode(session, mode)
    ) && acpRunningPermission(session) !== mode
  )
}

/** Moves a running chat to `mode` live; defers on mid-turn busy refusal when `hooks` are supplied. */
export function applyAcpPermissionModeWithDeferral(
  session: LivePermissionSession,
  mode: AgentChatPermissionChoice,
  bound: Pick<AcpOptionWriteBound, 'timeoutMs'>,
  hooks?: AcpDeferredPermissionHooks
): Promise<void> {
  if (!session.spec.permissionModeConfig) {
    if (!session.launchArgsGrantFullAccess) {
      session.permission = mode
      session.options.applied.set('permissionMode', mode === 'full-access' ? 'full-access' : 'ask')
    }
    return Promise.resolve()
  }
  const version = nextAcpPermissionPickVersion(session)
  clearDeferredAcpPermissionMode(session)
  return queueAcpPermissionWrite(session, async (write) => {
    if (acpPermissionPickVersion(session) !== version) {
      return
    }
    try {
      await write(mode, bound.timeoutMs)
    } catch (error: unknown) {
      if (
        mode !== 'own' &&
        acpPermissionPickVersion(session) === version &&
        isAcpPermissionModeBusy(session, error) &&
        hooks
      ) {
        syncDeferredAcpCommandPermission(session, mode)
        deferAcpPermissionMode(session, mode, hooks, false)
        return
      }
      throw error
    }
    if (acpPermissionPickVersion(session) === version) {
      hooks?.onApplied?.()
    }
  })
}

/** Defers applying `mode` until the session goes idle, with bounded retries and turn-end wakeups. */
export function deferAcpPermissionMode(
  session: LivePermissionSession,
  mode: AgentChatPermissionMode,
  hooks: AcpDeferredPermissionHooks,
  advancePick = true
): void {
  if (!session.spec.permissionModeConfig || session.permissionModes?.[mode] === undefined) {
    return
  }
  if (acpRunningPermission(session) === mode) {
    session.permission = mode
    clearDeferredAcpPermissionMode(session)
    return
  }
  if (advancePick) {
    nextAcpPermissionPickVersion(session)
  }
  clearDeferredAcpPermissionMode(session)
  const state: DeferredPermission = {
    mode,
    attempts: 0,
    settledTriggers: 0,
    timer: null,
    waitAbort: null,
    hooks
  }
  deferredModes.set(session, state)
  scheduleDeferredRetry(session, state)
}

/** Hints the deferred retry loop from incoming session updates; O(1) no-op when nothing is deferred. */
export function noteAcpDeferredPermissionActivity(
  session: LivePermissionSession,
  kind: 'streaming' | 'settled'
): void {
  const state = deferredModes.get(session)
  if (!state) {
    return
  }
  if (!isActiveDeferred(session, state)) {
    clearDeferredAcpPermissionMode(session)
    return
  }
  if (finishConverged(session, state) || state.hooks.turns?.running) {
    return
  }
  if (kind === 'streaming') {
    if (state.timer && state.attempts === 0) {
      armDeferredTimer(session, state, DEFERRED_BASE_DELAY_MS)
    }
    return
  }
  if (state.attempts < DEFERRED_MAX_ATTEMPTS) {
    armDeferredTimer(session, state, DEFERRED_SETTLED_DELAY_MS)
  } else if (state.settledTriggers < DEFERRED_MAX_SETTLED_TRIGGERS && !state.timer) {
    state.settledTriggers += 1
    armDeferredTimer(session, state, DEFERRED_SETTLED_DELAY_MS)
  }
}

/** Flushes any in-flight or deferred permission write before a prompt is admitted; throws a
 *  rejection if the agent is still mid-turn so the prompt never runs under the wrong mode. */
export async function flushDeferredAcpPermissionMode(
  session: LivePermissionSession,
  bound: Pick<AcpOptionWriteBound, 'timeoutMs'>
): Promise<void> {
  await acpPermissionWritesSettled(session)
  const state = deferredModes.get(session)
  if (state) {
    await attemptDeferredWrite(session, state, bound.timeoutMs, false, true)
  }
}

/** Releases timers and idle waiters when a session ends or is disposed. */
export function disposeAcpPermissionMode(session: LivePermissionSession): void {
  nextAcpPermissionPickVersion(session)
  clearDeferredAcpPermissionMode(session)
}

function armDeferredTimer(
  session: LivePermissionSession,
  state: DeferredPermission,
  delayMs: number
): void {
  if (state.timer) {
    clearTimeout(state.timer)
  }
  state.timer = setTimeout(() => {
    state.timer = null
    void attemptDeferredWrite(session, state, state.hooks.timeoutMs, true)
  }, delayMs)
  state.timer.unref?.()
}

function scheduleDeferredRetry(session: LivePermissionSession, state: DeferredPermission): void {
  if (!isActiveDeferred(session, state)) {
    clearDeferredAcpPermissionMode(session)
    return
  }
  if (finishConverged(session, state)) {
    return
  }
  if (state.hooks.turns?.running) {
    const abort = new AbortController()
    state.waitAbort = abort
    void state.hooks.turns.whenIdle(abort.signal).then(() => {
      if (!abort.signal.aborted && isActiveDeferred(session, state)) {
        state.waitAbort = null
        void attemptDeferredWrite(session, state, state.hooks.timeoutMs, true)
      }
    })
    return
  }
  if (state.attempts < DEFERRED_MAX_ATTEMPTS) {
    armDeferredTimer(
      session,
      state,
      Math.min(DEFERRED_MAX_DELAY_MS, DEFERRED_BASE_DELAY_MS * 2 ** state.attempts)
    )
  }
}

function attemptDeferredWrite(
  session: LivePermissionSession,
  state: DeferredPermission,
  timeoutMs: number,
  rescheduleOnBusy: boolean,
  foreground = false
): Promise<void> {
  if (!isActiveDeferred(session, state)) {
    clearDeferredAcpPermissionMode(session)
    return Promise.resolve()
  }
  return queueAcpPermissionWrite(session, async (write) => {
    if (!isActiveDeferred(session, state)) {
      return
    }
    try {
      await write(state.mode, timeoutMs)
    } catch (error: unknown) {
      if (!isActiveDeferred(session, state)) {
        return
      }
      if (isAcpPermissionModeBusy(session, error)) {
        if (rescheduleOnBusy) {
          state.attempts += 1
          scheduleDeferredRetry(session, state)
        }
        if (foreground) {
          const detail = error instanceof Error ? error.message : String(error)
          throw withProviderDiagnostic(
            new AgentSessionOptionRejectedError(error, 'optionRejected'),
            providerDiagnostic(detail, 'person')
          )
        }
        return
      }
      clearDeferredAcpPermissionMode(session)
      state.hooks.onFailed?.(state.mode, error)
      if (foreground) {
        throw error
      }
      return
    }
    if (deferredModes.get(session) === state) {
      clearDeferredAcpPermissionMode(session)
      state.hooks.onApplied?.()
    }
  })
}
