import {
  type AiVaultSessionTitle,
  isAiVaultTitleAgent
} from '../../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import type { AppState } from '@/store/types'
import { createAgentPaneConversationIndex } from '../../identity/pane-agent-conversation-index'
import {
  type AgentPaneConversation,
  collectAgentPaneConversations
} from '../../identity/pane-agent-conversations'
import { aiVaultTitleRequestKey } from './ai-vault-tab-title-freshness'

export type AiVaultTitleRequest = AgentPaneConversation<AiVaultSessionTitle['agent']>

export type AiVaultTitleRequestSnapshot = {
  requests: AiVaultTitleRequest[]
  byKey: ReadonlyMap<string, AiVaultTitleRequest>
  byTabId: ReadonlyMap<string, AiVaultTitleRequest>
}

export function collectAiVaultTitleRequests(state: AppState): AiVaultTitleRequest[] {
  return collectAgentPaneConversations(state, isAiVaultTitleAgent, { skipHostNamedTabs: true })
}

/** Incremental request catalog keyed by tab and request identity; updates only changed tabs. */
export function createAiVaultTitleRequestTracker() {
  const index = createAgentPaneConversationIndex(isAiVaultTitleAgent, {
    skipHostNamedTabs: true
  })
  const byKey = new Map<string, AiVaultTitleRequest>()
  const keyByTabId = new Map<string, string>()

  const sync = (state: AppState): { changed: boolean } => {
    const result = index.sync(state)
    if (result.changedTabIds === null) {
      byKey.clear()
      keyByTabId.clear()
      for (const [tabId, request] of index.byTabId) {
        const key = aiVaultTitleRequestKey(request)
        byKey.set(key, request)
        keyByTabId.set(tabId, key)
      }
      return { changed: result.changed }
    }
    if (result.changed) {
      for (const tabId of result.changedTabIds) {
        const prevKey = keyByTabId.get(tabId)
        if (prevKey !== undefined) {
          byKey.delete(prevKey)
          keyByTabId.delete(tabId)
        }
        const next = index.getByTabId(tabId)
        if (next) {
          const nextKey = aiVaultTitleRequestKey(next)
          byKey.set(nextKey, next)
          keyByTabId.set(tabId, nextKey)
        }
      }
    }
    return { changed: result.changed }
  }

  return {
    sync,
    snapshot(state: AppState): AiVaultTitleRequestSnapshot {
      sync(state)
      return { requests: index.list(), byKey, byTabId: index.byTabId }
    },
    byTabId: index.byTabId,
    hasAnyForHosts: (hosts: ReadonlySet<string>) => index.hasAnyForHosts(hosts),
    clear() {
      index.clear()
      byKey.clear()
      keyByTabId.clear()
    }
  }
}
