import type {
  AntigravityChatAuth,
  AntigravityChatSignInState,
  AntigravityChatSignInStatus
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

export type SettledAntigravityAuth = {
  runtimeId: string | undefined
  revision: number
  auth: AntigravityChatAuth
  flowKey: string | null
}

type HostAuthStatus = AntigravityChatSignInStatus & { runtimeId?: string }

const flowSignature = (flow: AntigravityChatSignInState | null | undefined): string | null =>
  flow ? `${flow.flowId ?? ''}|${flow.phase}|${flow.error ?? ''}` : null

/** Evaluates a host sign-in snapshot against the last settled one; returns whether auth changed
 *  (sign-in, account switch, or auth-method switch) and the updated settled baseline. */
export function advanceSettledAntigravityAuth(
  prev: SettledAntigravityAuth | null,
  state: HostAuthStatus | null
): { next: SettledAntigravityAuth | null; changed: boolean } {
  if (!state) {
    return { next: prev, changed: false }
  }
  const phase = state.flow?.phase
  if (phase === 'starting' || phase === 'waiting' || phase === 'verifying') {
    return { next: prev, changed: false }
  }
  const flowKey = flowSignature(state.flow)
  const next: SettledAntigravityAuth = {
    runtimeId: state.runtimeId,
    revision: state.revision,
    auth: state.auth,
    flowKey
  }
  if (!prev || (prev.runtimeId === next.runtimeId && prev.revision === next.revision)) {
    return { next, changed: false }
  }
  const signedIn =
    (state.auth === 'signedIn' && prev.auth !== 'signedIn') ||
    (phase === 'signedIn' && flowKey !== prev.flowKey)
  const clearedSignedOut = state.auth === 'unknown' && prev.auth === 'signedOut'
  const methodOrAccountChanged =
    flowKey === prev.flowKey && (state.auth === 'signedIn' || state.auth === 'unknown')
  return { next, changed: signedIn || clearedSignedOut || methodOrAccountChanged }
}
