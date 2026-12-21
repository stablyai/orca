import type {
  AntigravityChatSignInIntent,
  AntigravityChatSignInState,
  AntigravityChatSignInStatus
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

export type SignInHostStatus = AntigravityChatSignInStatus & { runtimeId?: string }

export type SignInAttempt = {
  intent: AntigravityChatSignInIntent
  accountId?: string | null
  hadBaseline: boolean
  previousFlow: string | null | undefined
  previousRuntime: string | undefined
  previousRevision: number | undefined
  accepted?: { flowId: string; runtimeId: string }
  receipt?: SignInHostStatus
}

export type SignInTarget = { accountId: string; flowId: string | null; runtimeId?: string }

export type SignInNotes = {
  error: string | null
  errorSource?: 'start' | 'cancel' | null
  /** FlowId (for cancel) or startErrorFlowKey (for start) when `error` was recorded. */
  errorFlow?: string | null
  /** The intent of a rejected Start, preserved for retry until a new attempt or host flow replaces it. */
  failedIntent?: AntigravityChatSignInIntent | null
  target?: SignInTarget | null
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
  target: null,
  openFailed: false,
  attempt: null,
  dismissedFlow: null
}

const isSignInFlowRunning = (flow: AntigravityChatSignInState | null | undefined): boolean =>
  flow?.phase === 'starting' || flow?.phase === 'waiting' || flow?.phase === 'verifying'

const sameRt = (a?: string, b?: string) => !a || !b || a === b
const matches = (t: SignInTarget | null | undefined, s: SignInHostStatus | null) =>
  Boolean(
    t && s && t.flowId !== null && s.flow?.flowId === t.flowId && sameRt(t.runtimeId, s.runtimeId)
  )
const awaiting = (t: SignInTarget, a: SignInAttempt | null) =>
  t.flowId !== null && a?.accepted?.flowId === t.flowId && sameRt(t.runtimeId, a.accepted.runtimeId)

export const signInTarget = {
  preserve: (n: SignInNotes, s: SignInHostStatus | null) =>
    n.target && isSignInFlowRunning(s?.flow) && matches(n.target, s) ? n.target : null,
  accept: (
    prev: SignInTarget | null | undefined,
    accountId: string | undefined,
    flowId: string,
    runtimeId: string
  ) =>
    prev?.flowId === flowId && sameRt(prev.runtimeId, runtimeId)
      ? prev
      : accountId
        ? { accountId, flowId, runtimeId }
        : null,
  clear: (n: SignInNotes, cur: SignInHostStatus | null): Partial<SignInNotes> | null => {
    const dismissedFlow = endedSignInFlowKey(cur?.flow) ?? n.dismissedFlow ?? null
    return n.error !== null || dismissedFlow !== (n.dismissedFlow ?? null)
      ? {
          ...NO_SIGN_IN_NOTES,
          attempt: n.attempt,
          openFailed: n.openFailed,
          target: signInTarget.preserve(n, cur),
          dismissedFlow
        }
      : null
  },
  visible: (
    n: SignInNotes,
    known: SignInHostStatus | null,
    shown: AntigravityChatSignInState | null
  ) => {
    const t = n.target
    if (!t) {
      return n.attempt?.accountId ?? null
    }
    const ok =
      t.flowId === null
        ? n.error !== null && n.errorSource === 'start'
        : awaiting(t, n.attempt) || (shown !== null && matches(t, known))
    return ok ? t.accountId : null
  }
}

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
  error: string,
  accountId?: string | null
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
  const errorFlow = currentObserved ? startErrorFlowKey(currentFlow) : undefined
  const owned = signInTarget.preserve(notes, currentObserved)
  if (owned) {
    return { attempt: null, target: owned, error, errorSource: 'start', errorFlow }
  }
  return {
    attempt: null,
    failedIntent:
      superseded || preservesVisibleChangeAccount(intent, currentFlow, notes.dismissedFlow)
        ? null
        : intent,
    target:
      superseded || !accountId
        ? null
        : { accountId, flowId: null, runtimeId: currentObserved?.runtimeId },
    error,
    errorSource: 'start',
    errorFlow
  }
}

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
    const staleStreamFrame =
      !attempt.accepted &&
      attempt.previousRevision !== undefined &&
      state.runtimeId === attempt.previousRuntime &&
      state.revision <= attempt.previousRevision
    const incorporated = receipt
      ? state.runtimeId === receipt.runtimeId && state.revision >= receipt.revision
      : !staleStreamFrame &&
        state.flow?.flowId &&
        (state.flow.flowId === attempt.accepted?.flowId ||
          (attempt.hadBaseline
            ? state.flow.flowId !== attempt.previousFlow
            : isSignInFlowRunning(state.flow)))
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
  let errorSource = notes.errorSource
  if (notes.errorSource === 'cancel') {
    if (
      notes.error !== null &&
      (nextFlowId !== (notes.errorFlow ?? null) || !isSignInFlowRunning(effectiveState.flow))
    ) {
      next.error = null
      next.errorSource = null
      next.errorFlow = null
      next.failedIntent = null
      errorSource = null
      changed = true
    }
  } else if (notes.errorSource === 'start' && notes.errorFlow === undefined) {
    // An owned running flow supersedes an unknown-state Start failure (e.g. lost Start reply);
    // otherwise latch the first observed flow so an old ended flow does not look newer.
    if (effectiveState.flow?.flowId != null && isSignInFlowRunning(effectiveState.flow)) {
      next.error = null
      next.errorSource = null
      next.errorFlow = null
      next.failedIntent = null
      errorSource = null
      changed = true
    } else {
      next.errorFlow = startErrorFlowKey(effectiveState.flow)
      if (
        preservesVisibleChangeAccount(notes.failedIntent, effectiveState.flow, notes.dismissedFlow)
      ) {
        next.failedIntent = null
      }
      changed = true
    }
  } else if (effectiveState.flow) {
    const nextKey = startErrorFlowKey(effectiveState.flow)
    if (nextKey !== (notes.errorFlow ?? '')) {
      if (notes.error !== null) {
        next.error = null
        next.errorSource = null
        next.errorFlow = null
        errorSource = null
        changed = true
      }
      if (notes.failedIntent) {
        next.failedIntent = null
        changed = true
      }
    }
  }
  const t = notes.target
  if (
    t &&
    (t.flowId === null
      ? errorSource !== 'start'
      : !(attemptCleared ? false : awaiting(t, attempt)) &&
        (!matches(t, effectiveState) || effectiveState.flow?.phase === 'signedIn'))
  ) {
    next.target = null
    changed = true
  }
  return changed ? { ...notes, ...next } : notes
}
