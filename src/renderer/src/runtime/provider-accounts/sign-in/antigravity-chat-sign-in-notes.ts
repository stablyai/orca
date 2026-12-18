import type {
  AntigravityChatSignInIntent,
  AntigravityChatSignInState,
  AntigravityChatSignInStatus
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

export type SignInHostStatus = AntigravityChatSignInStatus & { runtimeId?: string }

export type SignInAttempt = {
  intent: AntigravityChatSignInIntent
  previousFlow: string | null | undefined
  previousRuntime: string | undefined
  accepted?: { flowId: string; runtimeId: string }
  receipt?: SignInHostStatus
}

export type SignInNotes = {
  error: string | null
  errorSource?: 'start' | 'cancel' | null
  /** The observed flowId when `error` was recorded; supersedes stale local errors cleanly. */
  errorFlow?: string | null
  /** The intent of a rejected Start, preserved for retry until a new attempt or host flow replaces it. */
  failedIntent?: AntigravityChatSignInIntent | null
  openFailed: boolean
  /** An ended flow that described agy's previous login, hidden until another flow replaces it. */
  dismissedFlow?: string | null
  attempt: SignInAttempt | null
}

export const NO_SIGN_IN_NOTES: SignInNotes = {
  error: null,
  errorSource: null,
  errorFlow: null,
  failedIntent: null,
  openFailed: false,
  attempt: null,
  dismissedFlow: null
}

const isSignInFlowRunning = (flow: AntigravityChatSignInState | null | undefined): boolean =>
  flow?.phase === 'starting' || flow?.phase === 'waiting' || flow?.phase === 'verifying'

export const endedSignInFlowKey = (
  flow: AntigravityChatSignInState | null | undefined
): string | null =>
  flow && (flow.phase === 'failed' || flow.phase === 'cancelled' || flow.phase === 'expired')
    ? `${flow.flowId ?? ''}|${flow.phase}|${flow.error ?? ''}`
    : null

/** Clears a stale local RPC error or completed optimistic attempt once the host stream supersedes it. */
export function reconcileSignInNotes(
  notes: SignInNotes,
  state: SignInHostStatus | null
): SignInNotes {
  const next: Partial<SignInNotes> = {}
  let changed = false
  const { attempt } = notes
  let attemptCleared = false
  if (attempt && state) {
    const { receipt } = attempt
    const displaced =
      attempt.accepted &&
      state.runtimeId !== undefined &&
      state.runtimeId !== attempt.accepted.runtimeId &&
      state.runtimeId !== attempt.previousRuntime
    const incorporated = receipt
      ? state.runtimeId === receipt.runtimeId && state.revision >= receipt.revision
      : state.flow?.flowId &&
        (state.flow.flowId === attempt.accepted?.flowId ||
          state.flow.flowId !== attempt.previousFlow)
    if (displaced || incorporated) {
      next.attempt = null
      attemptCleared = true
      changed = true
    }
  }
  const effectiveState = attemptCleared ? state : (attempt?.receipt ?? state)
  if (!effectiveState) {
    return changed ? { ...notes, ...next } : notes
  }
  const nextFlowId = effectiveState.flow?.flowId ?? null
  if (notes.errorSource === 'start' && notes.errorFlow === undefined) {
    // Latch the first observed flow after an unknown-state Start failure so it doesn't look newer.
    next.errorFlow = nextFlowId
    changed = true
  } else {
    const differentNonNullFlow = nextFlowId !== null && nextFlowId !== (notes.errorFlow ?? null)
    if (notes.error !== null) {
      const cancelSettled =
        notes.errorSource === 'cancel' &&
        (nextFlowId !== (notes.errorFlow ?? null) || !isSignInFlowRunning(effectiveState.flow))
      if (cancelSettled || (notes.errorSource !== 'cancel' && differentNonNullFlow)) {
        next.error = null
        next.errorSource = null
        next.errorFlow = null
        changed = true
      }
    }
    if (notes.failedIntent && differentNonNullFlow) {
      next.failedIntent = null
      changed = true
    }
  }
  return changed ? { ...notes, ...next } : notes
}
