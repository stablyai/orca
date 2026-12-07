import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  lookupTabSessionHistoryRow,
  resolveTabSessionHistorySubject,
  type NativeChatTabSession
} from './tab-session-history-switch'

/** A chat or terminal tab whose Session History row a bookmark would keep. */
export type TabBookmarkTarget = {
  tab: Pick<TerminalTab, 'id' | 'worktreeId'>
  /** Set only for a native chat tab. */
  nativeChat?: NativeChatTabSession
}

/** The active group's active chat or agent terminal, when History could list its conversation. */
export function resolveActiveTabBookmarkTarget(
  state: AppState,
  worktreeId: string | null,
  groupId: string | null
): TabBookmarkTarget | null {
  if (!worktreeId || !groupId) {
    return null
  }
  const group = (state.groupsByWorktree[worktreeId] ?? []).find((entry) => entry.id === groupId)
  const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (entry) => entry.id === group?.activeTabId && entry.groupId === groupId
  )
  const target: TabBookmarkTarget | null =
    tab?.contentType === 'agent-session'
      ? {
          tab: { id: tab.id, worktreeId },
          nativeChat: { sessionId: tab.entityId, agent: tab.agentSessionAgent }
        }
      : tab?.contentType === 'terminal'
        ? { tab: { id: tab.entityId, worktreeId } }
        : null
  return target && resolveTabSessionHistorySubject(state, target) ? target : null
}

/**
 * The tab's saved conversation as Session History lists it; null when it has none yet, undefined
 * when cancelled. Only a user's own request may spend a forced rescan for a newer conversation.
 */
export async function findTabBookmarkRow(
  target: TabBookmarkTarget,
  options: { isCancelled: () => boolean; userRequested?: boolean }
): Promise<AiVaultSession | null | undefined> {
  const subject = resolveTabSessionHistorySubject(useAppStore.getState(), target)
  if (!subject) {
    return null
  }
  return lookupTabSessionHistoryRow(subject, (args) => window.api.aiVault.listSessions(args), {
    requestToken: createNonSecureContextUuid(),
    ...options
  })
}
