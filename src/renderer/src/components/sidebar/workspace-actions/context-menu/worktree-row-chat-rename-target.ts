import { chatPaneKeySessionId } from '../../../../../../shared/agent-session/view/chat-pane-address'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useAppStore } from '@/store'
import { isBotChatTab } from '@/components/bots/bot-workspace'
import { structuredChatTabForAgentRow } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { isExecutionHostForWorktree } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  captureChatRenameTarget,
  type ChatRenameTarget
} from '@/components/tab-bar/session-actions/chat-rename-target'

export function worktreeRowChatRenameTarget(
  worktree: Worktree,
  target: Element
): ChatRenameTarget | null {
  const row = target.closest<HTMLElement>('[data-workspace-agent-row]')?.dataset
  const sessionId = chatPaneKeySessionId(row?.workspaceAgentRow ?? '')
  if (!row?.agentTabId || !sessionId) {
    return null
  }
  const state = useAppStore.getState()
  const tab = structuredChatTabForAgentRow(
    state.unifiedTabsByWorktree,
    worktree.id,
    row.agentTabId,
    sessionId
  )
  if (!tab || isBotChatTab(tab, state)) {
    return null
  }
  if (
    worktree.hostId &&
    !isExecutionHostForWorktree(
      state,
      worktree.id,
      worktree.hostId,
      structuredAgentSessionOwnerForTab(state, tab)
    )
  ) {
    return null
  }
  return captureChatRenameTarget(tab, target.ownerDocument.activeElement)
}
