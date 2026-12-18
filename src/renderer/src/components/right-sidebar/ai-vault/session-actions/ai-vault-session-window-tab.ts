import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { findStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultOriginalPaneTarget } from './ai-vault-original-pane'

export type AiVaultSessionWindowTab = {
  worktreeId: string
  /** Tab-bar id, which window moves claim; a terminal pane target carries the terminal's entity id. */
  tabId: string
  groupId: string
}

/** The tab an open session is drawn in, so the session's menu can move that tab to another window. */
export function findAiVaultSessionWindowTab(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  session: AiVaultSession,
  originalPaneTarget: AiVaultOriginalPaneTarget | null
): AiVaultSessionWindowTab | null {
  const structured = session.structuredSession
  const chatTab = structured
    ? findStructuredAgentSessionTab(state.unifiedTabsByWorktree, {
        workspaceId: structured.workspaceId,
        sessionId: structured.sessionId
      })
    : null
  const tab =
    chatTab ??
    (originalPaneTarget
      ? state.unifiedTabsByWorktree[originalPaneTarget.worktreeId]?.find(
          (candidate) =>
            candidate.contentType === 'terminal' && candidate.entityId === originalPaneTarget.tabId
        )
      : undefined)
  return tab ? { worktreeId: tab.worktreeId, tabId: tab.id, groupId: tab.groupId } : null
}

/** Reads the store once; menu content mounts only while open, so this runs once per open, like the tab menu. */
export function readAiVaultSessionWindowTab(
  session: AiVaultSession,
  originalPaneTarget: AiVaultOriginalPaneTarget | null
): AiVaultSessionWindowTab | null {
  return findAiVaultSessionWindowTab(useAppStore.getState(), session, originalPaneTarget)
}
