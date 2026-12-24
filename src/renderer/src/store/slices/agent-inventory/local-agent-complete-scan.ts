import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { isIncompleteAgentList, readAgentListReply } from './incomplete-agent-lists'
import type { LocalAgentInventoryLifecycle } from './local-detected-agent-store-state'
import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

/** Waits for every folder, silently: a dead one must not put pickers back into detecting. */
export function scanAllLocalAgentFolders(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
  lifecycle: LocalAgentInventoryLifecycle,
  worktreeId?: string | null
): Promise<TuiAgent[] | null> {
  const context = getLocalAgentPreflightContext(get(), undefined, undefined, worktreeId)
  const contextKey = localAgentInventoryContextKey(context)
  const running = lifecycle.completeScanPromises.get(contextKey)
  if (running) {
    return running
  }
  const isCurrent = (): boolean => lifecycle.completeScanPromises.get(contextKey) === pending
  const pending: Promise<TuiAgent[] | null> = window.api.preflight
    .detectAgents({ ...context, enabledOnly: true })
    .then((reply) => {
      const agents = readAgentListReply(reply)
      const listed = get().localDetectedAgentIdsByContext[contextKey]
      if (isCurrent() && listed && isIncompleteAgentList(listed)) {
        lifecycle.lastFreshAtByContext.set(contextKey, Date.now())
        set((state) => ({
          localDetectedAgentIdsByContext: {
            ...state.localDetectedAgentIdsByContext,
            [contextKey]: agents
          },
          ...(state.detectedAgentIds === listed ? { detectedAgentIds: agents } : {})
        }))
      }
      return agents
    })
    .catch(() => null)
    .finally(() => {
      if (isCurrent()) {
        lifecycle.completeScanPromises.delete(contextKey)
      }
    })
  lifecycle.completeScanPromises.set(contextKey, pending)
  return pending
}
