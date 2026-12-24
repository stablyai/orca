import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { isIncompleteAgentList } from './incomplete-agent-lists'
import type { AppState } from '../../types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

export type LocalAgentInventoryOutcome = {
  ids: TuiAgent[] | null
  state: 'pending' | 'successful' | 'failed'
  /** The last answered attempt failed; stays set while another runs. */
  lastAttemptFailed: boolean
}

/** A context's list and latest attempt outcome; a list kept through a failed refresh is failed. */
export function readLocalAgentInventoryOutcome(
  state: AppState,
  worktreeId: string | null | undefined,
  failedContextKeys: ReadonlySet<string>,
  keptThroughFailure: WeakSet<TuiAgent[]>
): LocalAgentInventoryOutcome {
  const key = localAgentInventoryContextKey(
    getLocalAgentPreflightContext(state, undefined, undefined, worktreeId)
  )
  const ids = state.localDetectedAgentIdsByContext[key] ?? null
  const inFlight =
    state.isDetectingLocalAgentsByContext[key] || state.isRefreshingLocalAgentsByContext[key]
  const lastAttemptFailed =
    failedContextKeys.has(key) ||
    (ids !== null &&
      (keptThroughFailure.has(ids) || (ids.length === 0 && isIncompleteAgentList(ids))))
  return {
    ids,
    state: ids === null || inFlight ? 'pending' : lastAttemptFailed ? 'failed' : 'successful',
    lastAttemptFailed
  }
}
