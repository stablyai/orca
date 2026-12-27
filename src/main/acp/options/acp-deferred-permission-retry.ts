import type { AgentChatPermissionMode } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { errorMessage } from '../../../shared/errors/error-message'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { AcpDeferredPermissionHooks } from './acp-live-permission-mode'

export const DEFERRED_BASE_DELAY_MS = 5_000
export const DEFERRED_SETTLED_DELAY_MS = 150
export const DEFERRED_MAX_DELAY_MS = 30_000
export const DEFERRED_MAX_ATTEMPTS = 6
export const DEFERRED_MAX_SETTLED_TRIGGERS = 2

export type DeferredPermissionState = {
  mode: AgentChatPermissionMode
  version: number
  attempts: number
  settledTriggers: number
  inFlight: boolean
  pendingSettled: boolean
  timer: ReturnType<typeof setTimeout> | null
  waitAbort: AbortController | null
  hooks: AcpDeferredPermissionHooks
}

export function createDeferredPermissionState(
  mode: AgentChatPermissionMode,
  version: number,
  hooks: AcpDeferredPermissionHooks
): DeferredPermissionState {
  return {
    mode,
    version,
    attempts: 0,
    settledTriggers: 0,
    inFlight: false,
    pendingSettled: false,
    timer: null,
    waitAbort: null,
    hooks
  }
}

export function asPermissionRejection(error: unknown): AgentSessionOptionRejectedError {
  if (error instanceof AgentSessionOptionRejectedError) {
    return error
  }
  const detail = errorMessage(error)
  return withProviderDiagnostic(
    new AgentSessionOptionRejectedError(error, 'optionRejected'),
    providerDiagnostic(detail, 'person')
  )
}

export function clearDeferredRetryHandles(state: DeferredPermissionState): void {
  if (state.timer) {
    clearTimeout(state.timer)
    state.timer = null
  }
  state.waitAbort?.abort()
  state.waitAbort = null
}

export function hasDeferredBackgroundBudget(state: DeferredPermissionState): boolean {
  return state.attempts < DEFERRED_MAX_ATTEMPTS + state.settledTriggers
}

export function armDeferredTimer(
  state: DeferredPermissionState,
  delayMs: number,
  onFire: () => void
): void {
  if (state.timer) {
    clearTimeout(state.timer)
  }
  state.timer = setTimeout(() => {
    state.timer = null
    onFire()
  }, delayMs)
  state.timer.unref?.()
}

export function scheduleDeferredSettledHint(
  state: DeferredPermissionState,
  onFire: () => void
): void {
  if (state.attempts < DEFERRED_MAX_ATTEMPTS) {
    armDeferredTimer(state, DEFERRED_SETTLED_DELAY_MS, onFire)
  } else if (state.settledTriggers < DEFERRED_MAX_SETTLED_TRIGGERS && !state.timer) {
    state.settledTriggers += 1
    armDeferredTimer(state, DEFERRED_SETTLED_DELAY_MS, onFire)
  }
}

export function scheduleDeferredBackoffOrIdle(
  state: DeferredPermissionState,
  isActive: () => boolean,
  onFire: () => void
): void {
  if (state.inFlight) {
    return
  }
  if (state.hooks.turns?.running) {
    const abort = new AbortController()
    state.waitAbort = abort
    void state.hooks.turns.whenIdle(abort.signal).then(() => {
      if (!abort.signal.aborted && isActive()) {
        state.waitAbort = null
        onFire()
      }
    })
    return
  }
  if (state.attempts < DEFERRED_MAX_ATTEMPTS) {
    armDeferredTimer(
      state,
      Math.min(DEFERRED_MAX_DELAY_MS, DEFERRED_BASE_DELAY_MS * 2 ** state.attempts),
      onFire
    )
  }
}
