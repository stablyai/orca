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
  invalidation: number
}

type HostAuthStatus = AntigravityChatSignInStatus & { runtimeId?: string }

const flowSignature = (flow: AntigravityChatSignInState | null | undefined): string | null =>
  flow ? `${flow.flowId ?? ''}|${flow.phase}|${flow.error ?? ''}` : null

/** Evaluates a host sign-in snapshot against the last settled one; separates verified/positive
 *  auth changes (`changed`) from broader catalog invalidations (`catalogChanged`, including
 *  `signedOut -> unknown` re-probes and credential removals). */
export function advanceSettledAntigravityAuth(
  prev: SettledAntigravityAuth | null,
  state: HostAuthStatus | null
): { next: SettledAntigravityAuth | null; changed: boolean; catalogChanged: boolean } {
  if (!state) {
    return { next: prev, changed: false, catalogChanged: false }
  }
  const phase = state.flow?.phase
  if (phase === 'starting' || phase === 'waiting' || phase === 'verifying') {
    return { next: prev, changed: false, catalogChanged: false }
  }
  const flowKey = flowSignature(state.flow)
  const next: SettledAntigravityAuth = {
    runtimeId: state.runtimeId,
    revision: state.revision,
    auth: state.auth,
    flowKey,
    invalidation: state.invalidation ?? 0
  }
  if (!prev || (prev.runtimeId === next.runtimeId && prev.revision === next.revision)) {
    return { next, changed: false, catalogChanged: false }
  }
  const sameRuntime = prev.runtimeId === next.runtimeId
  const invalidated = sameRuntime && next.invalidation > prev.invalidation
  const signedIn =
    (state.auth === 'signedIn' && prev.auth !== 'signedIn') ||
    (phase === 'signedIn' && flowKey !== prev.flowKey)
  const methodOrAccountChanged =
    !invalidated &&
    sameRuntime &&
    flowKey === prev.flowKey &&
    prev.auth === state.auth &&
    (state.auth === 'signedIn' || state.auth === 'unknown')
  const changed = signedIn || methodOrAccountChanged
  const catalogChanged =
    changed ||
    invalidated ||
    !sameRuntime ||
    (state.auth === 'unknown' && (prev.auth === 'signedOut' || prev.auth === 'signedIn'))
  return { next, changed, catalogChanged }
}

export type AntigravityAuthVersions = {
  authVersion: number
  catalogVersion: number
  lastSettled: SettledAntigravityAuth | null
}

export const initialAntigravityAuthVersions = (): AntigravityAuthVersions => ({
  authVersion: 0,
  catalogVersion: 0,
  lastSettled: null
})

export function applySettledAntigravityAuth(
  versions: AntigravityAuthVersions,
  state: HostAuthStatus | null
): boolean {
  const { next, changed, catalogChanged } = advanceSettledAntigravityAuth(
    versions.lastSettled,
    state
  )
  versions.lastSettled = next
  if (changed) {
    versions.authVersion += 1
  }
  if (catalogChanged) {
    versions.catalogVersion += 1
  }
  return catalogChanged
}
