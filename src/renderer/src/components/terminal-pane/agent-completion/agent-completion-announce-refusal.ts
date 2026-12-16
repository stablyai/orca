import type {
  AgentCompletionCoordinatorOptions,
  HookDispatchKind,
  HookDispatchRefusal
} from './agent-completion-coordinator-types'

/** Why a pane cannot announce now: re-arming after a reset, gone, or no agent seen; null if it can. */
export function announceRefusal(
  requiresFreshWorking: boolean,
  isLive: () => boolean,
  hasAgentRunEvidence: boolean
): HookDispatchRefusal | null {
  if (requiresFreshWorking) {
    return 'fresh-working'
  }
  if (!isLive()) {
    return 'not-live'
  }
  return hasAgentRunEvidence ? null : 'no-agent-evidence'
}

/** Why: a refused hook end or needs-input was silent, so a lost alert could not be traced. */
export function reportHookRefusal(
  options: Pick<AgentCompletionCoordinatorOptions, 'onHookDispatchRefused'> | null,
  kind: HookDispatchKind,
  refusal: HookDispatchRefusal | null
): HookDispatchRefusal | null {
  if (refusal !== null) {
    options?.onHookDispatchRefused?.(kind, refusal)
  }
  return refusal
}
