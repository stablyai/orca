import type { LocalAgentInventoryScope } from '@/runtime/hosts/preflight/local-preflight-context'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import type { AppState } from '../../types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

/** A context's list and latest attempt outcome; a list kept through a failed refresh is failed. */
export function readLocalAgentInventoryOutcome(
  state: AppState,
  scope: LocalAgentInventoryScope | undefined,
  failedContextKeys: ReadonlySet<string>,
  keptThroughFailure: WeakSet<TuiAgent[]>
): { ids: TuiAgent[] | null; state: 'pending' | 'successful' | 'failed' } {
  const key = localAgentInventoryContextKey(
    getLocalAgentPreflightContext(state, undefined, undefined, scope)
  )
  const ids = state.localDetectedAgentIdsByContext[key] ?? null
  const inFlight =
    state.isDetectingLocalAgentsByContext[key] || state.isRefreshingLocalAgentsByContext[key]
  return {
    ids,
    state:
      ids === null || inFlight
        ? 'pending'
        : failedContextKeys.has(key) || keptThroughFailure.has(ids)
          ? 'failed'
          : 'successful'
  }
}
