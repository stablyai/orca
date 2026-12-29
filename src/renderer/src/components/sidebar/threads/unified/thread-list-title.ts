import type { Translate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { isAgentOnlyTitle } from '#shared/agent-status/presentation/agent-row-conversation-name'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import { firstAgentMessage } from './unnamed-thread-name'

/** The thread list calls an unnamed thread a chat, as its New button does; saved titles keep the shared name. */
function threadListTitle(title: string, t: Translate): string {
  return title.trim() === t('threads.untitled', 'New thread')
    ? t('threads.newChat', 'New chat')
    : title.trim()
}

/** What the thread is about; its agent's own name says nothing the icon does not. */
export function threadRowTitle(
  thread: SidebarThread,
  workspace: string | undefined,
  t: Translate
): string {
  const { paneTitle, tab, agentType, plainTerminal } = thread
  const chosen = tab.customTitle?.trim() === paneTitle.trim()
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  // "Terminal 2" is only where the agent runs.
  const first =
    !plainTerminal && !chosen && entry && paneTitle.trim() === tab.defaultTitle
      ? firstAgentMessage(entry)
      : ''
  if (first) {
    return first
  }
  if (plainTerminal || chosen || !isAgentOnlyTitle(paneTitle, agentType)) {
    return threadListTitle(paneTitle, t) || workspace || t('threads.newChat', 'New chat')
  }
  return (entry && getAgentRowPrimaryText(entry)) || workspace || t('threads.newChat', 'New chat')
}

/** The delete dialog can open from either sidebar view. */
export function shownThreadTitle(thread: SidebarThread, t: Translate): string {
  return !isSecondaryAppWindow() && showsThreadListOnly(useAppStore.getState().settings)
    ? threadRowTitle(thread, thread.worktree.displayName?.trim(), t)
    : thread.paneTitle
}
