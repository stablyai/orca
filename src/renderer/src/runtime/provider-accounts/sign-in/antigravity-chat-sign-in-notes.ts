import type {
  AntigravityChatSignInIntent,
  AntigravityChatSignInState,
  AntigravityChatSignInStatus
} from '#shared/agent-accounts/antigravity/antigravity-account-types'

export type SignInHostStatus = AntigravityChatSignInStatus & { runtimeId?: string }

export type SignInAttempt = {
  intent: AntigravityChatSignInIntent
  hadBaseline: boolean
  previousFlow: string | null | undefined
  previousRuntime: string | undefined
  previousRevision: number | undefined
  accepted?: { flowId: string; runtimeId: string }
  receipt?: SignInHostStatus
}

export type SignInNotes = {
  error: string | null
  errorSource?: 'start' | 'cancel' | null
  /** FlowId (for cancel) or startErrorFlowKey (for start) when `error` was recorded. */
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

export const startErrorFlowKey = (flow: AntigravityChatSignInState | null | undefined): string => {
  if (!flow) {
    return ''
  }
  const state = isSignInFlowRunning(flow) ? 'running' : `${flow.phase}|${flow.error ?? ''}`
  return `${flow.flowId ?? ''}|${state}`
}

const preservesVisibleChangeAccount = (
  intent: AntigravityChatSignInIntent | null | undefined,
  flow: AntigravityChatSignInState | null | undefined,
  dismissedFlow: string | null | undefined
): boolean => {
  const endedKey = endedSignInFlowKey(flow)
  return (
    intent === 'signIn' &&
    flow?.intent === 'changeAccount' &&
    endedKey !== null &&
    endedKey !== dismissedFlow
  )
}

/** Builds the note patch for a rejected Start RPC, or null when a live flow already superseded it. */
export function startRejectionNotesPatch(
  notes: SignInNotes,
  currentObserved: SignInHostStatus | null,
  intent: AntigravityChatSignInIntent,
  error: string
): Partial<SignInNotes> | null {
  const superseded = notes.attempt === null
  const currentFlow = currentObserved?.flow ?? null
  if (
    superseded &&
    currentFlow?.flowId != null &&
    (isSignInFlowRunning(currentFlow) || currentFlow.phase === 'signedIn')
  ) {
    return null
  }
  return {
    attempt: null,
    failedIntent:
      superseded || preservesVisibleChangeAccount(intent, currentFlow, notes.dismissedFlow)
        ? null
        : intent,
    error,
    errorSource: 'start',
    errorFlow: currentObserved ? startErrorFlowKey(currentFlow) : undefined
  }
}

export const endedSignInFlowKey = (
  flow: AntigravityChatSignInState | null | undefined
): string | null =>
  flow && (flow.phase === 'failed' || flow.phase === 'cancelled' || flow.phase === 'expired')
    ? `${flow.flowId ?? ''}|${flow.phase}|${flow.error ?? ''}`
    : null

/** True once the host itself reports what this attempt started, or a restart replaced the host that accepted it. */
function hostSupersedesAttempt(attempt: SignInAttempt, state: SignInHostStatus): boolean {
  const { accepted, receipt } = attempt
  const acceptingHostReplaced =
    accepted !== undefined &&
    state.runtimeId !== undefined &&
    state.runtimeId !== accepted.runtimeId &&
    state.runtimeId !== attempt.previousRuntime
  if (acceptingHostReplaced) {
    return true
  }
  if (receipt) {
    return state.runtimeId === receipt.runtimeId && state.revision >= receipt.revision
  }
  const sentBeforeAttempt =
    !accepted &&
    attempt.previousRevision !== undefined &&
    state.runtimeId === attempt.previousRuntime &&
    state.revision <= attempt.previousRevision
  const flowId = state.flow?.flowId
  if (sentBeforeAttempt || !flowId) {
    return false
  }
  if (flowId === accepted?.flowId) {
    return true
  }
  return attempt.hadBaseline ? flowId !== attempt.previousFlow : isSignInFlowRunning(state.flow)
}

const CLEARED_ERROR = { error: null, errorSource: null, errorFlow: null } as const

/** What the host's current flow changes about the recorded error, or null when the error still stands. */
function errorNotesPatch(
  notes: SignInNotes,
  flow: AntigravityChatSignInState | null | undefined
): Partial<SignInNotes> | null {
  if (notes.errorSource === 'cancel') {
    const cancelStillOpen =
      (flow?.flowId ?? null) === (notes.errorFlow ?? null) && isSignInFlowRunning(flow)
    return notes.error === null || cancelStillOpen ? null : { ...CLEARED_ERROR, failedIntent: null }
  }
  if (notes.errorSource === 'start' && notes.errorFlow === undefined) {
    // An owned running flow supersedes an unknown-state Start failure (e.g. lost Start reply);
    // otherwise latch the first observed flow so an old ended flow does not look newer.
    if (flow?.flowId != null && isSignInFlowRunning(flow)) {
      return { ...CLEARED_ERROR, failedIntent: null }
    }
    return {
      errorFlow: startErrorFlowKey(flow),
      ...(preservesVisibleChangeAccount(notes.failedIntent, flow, notes.dismissedFlow)
        ? { failedIntent: null }
        : {})
    }
  }
  const sameFlow = !flow || startErrorFlowKey(flow) === (notes.errorFlow ?? '')
  if (sameFlow || (notes.error === null && !notes.failedIntent)) {
    return null
  }
  return {
    ...(notes.error === null ? {} : CLEARED_ERROR),
    ...(notes.failedIntent ? { failedIntent: null } : {})
  }
}

/** Clears a stale local RPC error or completed optimistic attempt once the host stream supersedes it. */
export function reconcileSignInNotes(
  notes: SignInNotes,
  state: SignInHostStatus | null
): SignInNotes {
  const { attempt } = notes
  const attemptSuperseded =
    attempt !== null && state !== null && hostSupersedesAttempt(attempt, state)
  // Until the stream catches up, the host's own answer to the attempt is the newest state known.
  const newestState = attemptSuperseded ? state : (attempt?.receipt ?? state)
  const errorPatch = newestState ? errorNotesPatch(notes, newestState.flow) : null
  if (!attemptSuperseded && !errorPatch) {
    return notes
  }
  return { ...notes, ...(attemptSuperseded ? { attempt: null } : {}), ...errorPatch }
}
