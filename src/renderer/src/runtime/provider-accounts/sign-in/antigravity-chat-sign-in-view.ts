import type {
  AntigravityChatAuth,
  AntigravityChatSignInIntent,
  AntigravityChatSignInState,
  AntigravityChatSignInStatus
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RevisionedHostSnapshot } from '../../hosts/observations/revisioned-host-state-store'

export type AntigravityChatSignInView = {
  /** Whether the host has answered; `readFailed` says nothing about the sign-in. */
  status: RevisionedHostSnapshot<AntigravityChatSignInStatus>['kind']
  flow: AntigravityChatSignInState | null
  auth: AntigravityChatAuth
  /** Why this client's last request failed; empty when it gave no reason. */
  error: string | null
  /** The browser could not open the link this client asked for. */
  openFailed: boolean
  retryIntent: AntigravityChatSignInIntent
}

export type SignInAttemptNote = {
  intent: AntigravityChatSignInIntent
  previousFlow: string | null | undefined
  previousRuntime: string | undefined
  accepted?: { flowId: string; runtimeId: string }
  receipt?: AntigravityChatSignInStatus & { runtimeId?: string }
}

export type SignInNotes = Pick<AntigravityChatSignInView, 'error' | 'openFailed'> & {
  dismissedFlow: string | null
  attempt: SignInAttemptNote | null
}

export function endedSignInFlowKey(
  flow: AntigravityChatSignInState | null | undefined
): string | null {
  return flow && (flow.phase === 'failed' || flow.phase === 'cancelled' || flow.phase === 'expired')
    ? `${flow.flowId ?? ''}|${flow.phase}|${flow.error ?? ''}`
    : null
}

export function buildAntigravityChatSignInView(
  snapshot: RevisionedHostSnapshot<AntigravityChatSignInStatus>,
  known: (AntigravityChatSignInStatus & { runtimeId?: string }) | null,
  notes: SignInNotes
): AntigravityChatSignInView {
  const flow = known?.flow ?? null
  return {
    status: known ? 'known' : snapshot.kind,
    flow: notes.dismissedFlow && endedSignInFlowKey(flow) === notes.dismissedFlow ? null : flow,
    auth: known?.auth ?? 'unknown',
    error: notes.error,
    openFailed: notes.openFailed,
    retryIntent: notes.attempt?.receipt
      ? (notes.attempt.receipt.flow?.intent ?? 'signIn')
      : (notes.attempt?.intent ?? known?.flow?.intent ?? 'signIn')
  }
}
