import { isAgentFullAccessBlocked } from '#shared/agent-launch/permissions/agent-full-access-policy'
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AcpOptionWriteBound } from './acp-session-option-write'
import { acpNonSelectorModeTakesLive } from '../launch/acp-launch-permission-modes'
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
import {
  armDeferredTimer,
  asPermissionRejection,
  clearDeferredRetryHandles,
  createDeferredPermissionState,
  DEFERRED_BASE_DELAY_MS,
  type DeferredPermissionState,
  hasDeferredBackgroundBudget,
  scheduleDeferredBackoffOrIdle,
  scheduleDeferredSettledHint
} from './acp-deferred-permission-retry'

export { type AcpDeferredPermissionHooks } from './acp-live-permission-mode'
export { acpDeferredPermissionHooks } from './acp-deferred-permission-hooks'

type FailedPermission = {
  mode: AgentChatPermissionMode
  version: number
  error: unknown
}

const deferredModes = new WeakMap<object, DeferredPermissionState>()
const failedModes = new WeakMap<object, FailedPermission>()

const isActiveDeferred = (
  session: LivePermissionSession,
  state: DeferredPermissionState
): boolean => deferredModes.get(session) === state && state.hooks.isLive?.() !== false

function finishConverged(session: LivePermissionSession, state: DeferredPermissionState): boolean {
  if (acpRunningPermission(session) !== state.mode) {
    return false
  }
  session.permission = state.mode
  clearDeferredAcpPermissionMode(session)
  failedModes.delete(session)
  state.hooks.onApplied?.()
  return true
}

export function clearDeferredAcpPermissionMode(session: LivePermissionSession): void {
  const state = deferredModes.get(session)
  if (!state) {
    return
  }
  clearDeferredRetryHandles(state)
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
  // Launch arguments that skip approvals leave only with the process, even under `own`.
  // Nor can a process left to the agent's own settings be made to ask.
  const unpinned = session.spec.dialect.askCapabilities !== undefined && !session.askPinned
  const revoked =
    (mode === 'ask' && unpinned) ||
    (mode === 'own' && session.askPinned === true && !isAgentFullAccessBlocked()) ||
    (isAgentFullAccessBlocked() && (session.launchArgsGrantFullAccess || unpinned))
  const deferred =
    !session.turns.running &&
    acpModeTakesLive(session, mode) &&
    hasDeferredAcpPermissionMode(session, mode)
  return revoked || (!deferred && acpRunningPermission(session) !== mode)
}

/** Moves a running chat to `mode` live; defers on mid-turn busy refusal when `hooks` are supplied. */
export function applyAcpPermissionModeWithDeferral(
  session: LivePermissionSession,
  mode: AgentChatPermissionChoice,
  bound: Pick<AcpOptionWriteBound, 'timeoutMs'>,
  hooks?: AcpDeferredPermissionHooks
): Promise<void> {
  if (!session.spec.permissionModeConfig) {
    if (mode === 'auto') {
      return Promise.reject(
        new Error(`${session.spec.agent} requires a restart to switch to ${mode}`)
      )
    }
    if (acpNonSelectorModeTakesLive(session, mode)) {
      session.permission = mode
      session.options.applied.set('permissionMode', mode === 'full-access' ? 'full-access' : 'ask')
    }
    return Promise.resolve()
  }
  const version = nextAcpPermissionPickVersion(session, mode)
  clearDeferredAcpPermissionMode(session)
  failedModes.delete(session)
  return queueAcpPermissionWrite(session, async (write) => {
    if (acpPermissionPickVersion(session) !== version) {
      return
    }
    try {
      await write(mode, bound.timeoutMs, version)
    } catch (error: unknown) {
      if (mode !== 'own' && acpPermissionPickVersion(session) === version) {
        if (isAcpPermissionModeBusy(session, error) && hooks) {
          syncDeferredAcpCommandPermission(session, mode)
          deferAcpPermissionMode(session, mode, hooks, false)
          return
        }
        failedModes.set(session, { mode, version, error })
      }
      throw error
    }
    if (acpPermissionPickVersion(session) === version) {
      failedModes.delete(session)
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
    failedModes.delete(session)
    return
  }
  const version = advancePick
    ? nextAcpPermissionPickVersion(session, mode)
    : acpPermissionPickVersion(session)
  clearDeferredAcpPermissionMode(session)
  failedModes.delete(session)
  const state = createDeferredPermissionState(mode, version, hooks)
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
  if (state.inFlight) {
    if (kind === 'settled') {
      state.pendingSettled = true
    }
    return
  }
  if (kind === 'streaming') {
    if (state.timer && state.attempts === 0) {
      armDeferredTimer(state, DEFERRED_BASE_DELAY_MS, () => startBackgroundWrite(session, state))
    }
    return
  }
  scheduleDeferredSettledHint(state, () => startBackgroundWrite(session, state))
}

/** Flushes any in-flight, deferred, or failed permission write before a prompt is admitted. */
export async function flushDeferredAcpPermissionMode(
  session: LivePermissionSession,
  bound: Pick<AcpOptionWriteBound, 'timeoutMs'>
): Promise<void> {
  while (true) {
    await acpPermissionWritesSettled(session)
    const version = acpPermissionPickVersion(session)
    const state = deferredModes.get(session)
    if (state) {
      await attemptDeferredWrite(session, state, bound.timeoutMs, false, true)
      if (acpPermissionPickVersion(session) !== version) {
        continue
      }
      return
    }
    const failed = failedModes.get(session)
    if (failed) {
      if (failed.version !== version || acpRunningPermission(session) === failed.mode) {
        failedModes.delete(session)
        continue
      }
      throw asPermissionRejection(failed.error)
    }
    return
  }
}

/** Releases timers and idle waiters when a session ends or is disposed. */
export function disposeAcpPermissionMode(session: LivePermissionSession): void {
  nextAcpPermissionPickVersion(session)
  clearDeferredAcpPermissionMode(session)
  failedModes.delete(session)
}

function scheduleDeferredRetry(
  session: LivePermissionSession,
  state: DeferredPermissionState
): void {
  if (!isActiveDeferred(session, state)) {
    clearDeferredAcpPermissionMode(session)
    return
  }
  if (finishConverged(session, state)) {
    return
  }
  scheduleDeferredBackoffOrIdle(
    state,
    () => isActiveDeferred(session, state),
    () => startBackgroundWrite(session, state)
  )
}

function startBackgroundWrite(
  session: LivePermissionSession,
  state: DeferredPermissionState
): void {
  if (state.inFlight || !isActiveDeferred(session, state) || !hasDeferredBackgroundBudget(state)) {
    return
  }
  state.inFlight = true
  void attemptDeferredWrite(session, state, state.hooks.timeoutMs, true)
}

function attemptDeferredWrite(
  session: LivePermissionSession,
  state: DeferredPermissionState,
  timeoutMs: number,
  rescheduleOnBusy: boolean,
  foreground = false
): Promise<void> {
  if (!isActiveDeferred(session, state)) {
    state.inFlight = false
    clearDeferredAcpPermissionMode(session)
    return Promise.resolve()
  }
  if (foreground) {
    state.inFlight = true
  }
  return queueAcpPermissionWrite(session, async (write) => {
    try {
      if (
        !isActiveDeferred(session, state) ||
        (!foreground && !hasDeferredBackgroundBudget(state))
      ) {
        return
      }
      try {
        await write(state.mode, timeoutMs, state.version)
      } catch (error: unknown) {
        if (!isActiveDeferred(session, state)) {
          return
        }
        if (isAcpPermissionModeBusy(session, error)) {
          state.inFlight = false
          if (rescheduleOnBusy) {
            state.attempts += 1
          }
          if (state.pendingSettled) {
            state.pendingSettled = false
            scheduleDeferredSettledHint(state, () => startBackgroundWrite(session, state))
          } else if (rescheduleOnBusy) {
            scheduleDeferredRetry(session, state)
          }
          if (foreground) {
            throw asPermissionRejection(error)
          }
          return
        }
        clearDeferredAcpPermissionMode(session)
        failedModes.set(session, { mode: state.mode, version: state.version, error })
        state.hooks.onFailed?.(state.mode, error)
        if (foreground) {
          throw asPermissionRejection(error)
        }
        return
      }
      if (deferredModes.get(session) === state) {
        clearDeferredAcpPermissionMode(session)
        failedModes.delete(session)
        state.hooks.onApplied?.()
      }
    } finally {
      state.inFlight = false
    }
  })
}
