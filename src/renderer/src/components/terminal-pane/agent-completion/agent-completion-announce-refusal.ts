import type {
  AgentCompletionCoordinatorOptions,
  HookDispatchKind,
  HookDispatchRefusal
} from './agent-completion-coordinator-types'

/** Why a pane cannot announce now: re-arming after a reset, gone, or no agent seen; null if it can. */
export function announceRefusal(
  requiresFreshWorking: boolean,
  isLive: () => boolean,
  process: { hasAgentRunEvidence: boolean }
): HookDispatchRefusal | null {
  if (requiresFreshWorking) {
    return 'fresh-working'
  }
  if (!isLive()) {
    return 'not-live'
  }
  return process.hasAgentRunEvidence ? null : 'no-agent-evidence'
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

/** Why: a refused needs-input restated many times is one refusal, so report it once per token. */
export function createAttentionRefusalReporter(
  options: Pick<AgentCompletionCoordinatorOptions, 'onHookDispatchRefused'>
): (token: string, refusal: HookDispatchRefusal | null) => HookDispatchRefusal | null {
  let lastRefusedToken: string | null = null
  return (token, refusal) => {
    if (refusal !== null && token !== lastRefusedToken) {
      lastRefusedToken = token
      reportHookRefusal(options, 'attention', refusal)
    }
    return refusal
  }
}
