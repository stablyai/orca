import { getBrowserTabLabel } from '@/components/tab-bar/browser-tabs/browser-tab-label'
import type { Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  readLiveTabLabel,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { getEditorDisplayLabel } from '@/store/slices/editor/presentation/editor-labels'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { resolveTerminalDisplayLabel } from '#shared/workspace-layout/tab-groups/terminal-display-label'
import type { Worktree } from '#shared/worktree/types'
import { getSharedWorktreeAgentRowsSelector } from '../../workspace-card/activity/worktree-agent-rows-projection'
import { threadRowTitle } from './thread-list-title'
import { withoutArchivedRows } from './unarchived-agent-rows'
import { archivedForWorktree, useUnifiedThreads } from './unified-threads-store'
import { agentThreadName, isUnnamedThread } from './unnamed-thread-name'

/** A tab's name right now, as `TabFace` shows it; for a dialog, which needs no updates. */
function readTabName(tab: Tab, t: Translate): string {
  const state = useAppStore.getState()
  if (tab.contentType === 'terminal') {
    const terminals = state.tabsByWorktree[tab.worktreeId]
    const terminal = terminals?.find(({ id }) => id === tab.entityId)
    return resolveTerminalDisplayLabel({
      tab,
      terminalTab: terminal,
      worktreeTerminalTabs: terminals,
      generatedTitlesEnabled: state.settings?.tabAutoGenerateTitle === true,
      liveTitle: readLiveTerminalTabTitle(tab.entityId, terminal?.title ?? tab.label)
    })
  }
  if (tab.contentType === 'browser') {
    const browser = state.browserTabsByWorktree[tab.worktreeId]?.find(
      ({ id }) => id === tab.entityId
    )
    return browser ? getBrowserTabLabel(browser, t) : tab.label
  }
  const file = firstOpenFileById(state.openFiles, tab.entityId)
  return file ? getEditorDisplayLabel(file, undefined, t) : readLiveTabLabel(tab.id, tab.label)
}

/** The name the sidebar shows for a workspace right now, where that is not its saved one. */
export function readUnnamedThreadName(worktree: Worktree, t: Translate): string | null {
  const state = useAppStore.getState()
  if (state.settings?.experimentalUnifiedSidebar !== true || !isUnnamedThread(worktree, t)) {
    return null
  }
  const listed = useUnifiedThreads.getState()
  const threadsOnly = showsThreadListOnly(state.settings)
  if (!threadsOnly) {
    const [agent] = withoutArchivedRows(
      getSharedWorktreeAgentRowsSelector(worktree.id, worktree.hostId)(state),
      archivedForWorktree(listed, worktree.id)
    )
    if (agent) {
      return agentThreadName(agent.entry)
    }
  }
  const tab =
    selectActiveTabForWorktree(state, worktree.id) ?? state.unifiedTabsByWorktree[worktree.id]?.[0]
  if (!tab) {
    return null
  }
  const chat = tab.contentType === 'agent-session' ? chatPaneKey(tab.entityId) : null
  const thread =
    threadsOnly &&
    [...listed.threads, ...listed.archived, ...listed.snoozed.map((row) => row.thread)].find(
      (row) => !row.saved && (chat ? row.paneKey === chat : row.tab.id === tab.entityId)
    )
  if (thread) {
    return threadRowTitle(listed.present(thread), worktree.displayName.trim(), t)
  }
  return chat ? null : readTabName(tab, t) || null
}
