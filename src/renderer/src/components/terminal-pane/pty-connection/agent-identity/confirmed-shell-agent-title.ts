import { useAppStore } from '@/store/index'
import {
  readLiveRuntimePaneTitle,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { titleAfterConfirmedShell } from '../../../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-title-reset'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

export type ConfirmedShellAgentTitleSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'neutralTerminalTitle' | 'manager'>

// Clear only agent-named titles on confirmed shell return; plain codex/grok can leave OSC titles the shell never repaints.
export function clearStaleAgentTabTitleOnConfirmedShell(
  session: ConfirmedShellAgentTitleSession
): void {
  const state = useAppStore.getState()
  const currentTitle = readLiveRuntimePaneTitle(
    state.runtimePaneTitlesByTabId,
    session.deps.tabId,
    session.pane.id
  )
  const tab = (state.tabsByWorktree[session.deps.worktreeId] ?? []).find(
    (entry) => entry.id === session.deps.tabId
  )
  const neutralTitle = titleAfterConfirmedShell(
    currentTitle ?? (tab ? readLiveTerminalTabTitle(tab.id, tab.title) : undefined),
    session.neutralTerminalTitle()
  )
  if (neutralTitle === null) {
    return
  }
  session.deps.setRuntimePaneTitle(session.deps.tabId, session.pane.id, neutralTitle, {
    alsoTabTitle: session.manager.getActivePane()?.id === session.pane.id,
    syncRuntimeGraph: true
  })
}
