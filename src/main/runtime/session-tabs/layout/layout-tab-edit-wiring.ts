import { AgentGeneratedTabTitles } from '../../terminal/layout/agent-generated-tab-titles'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import { botHomeSessionId } from '../chat/bot-home-snapshot'
import { createRuntimeChatTabLayoutQueue } from '../chat/startup-chat-tab-batch'
import type {
  SessionTabLists,
  SessionTabListsDeps
} from '../publication/session-tab-lists-contract'
import { MainLayoutRenames } from './main-layout-renames'
import { MainLayoutTabMoves } from './main-layout-session-tab-move'
import { PublishedHeadlessTabs } from './published-headless-tabs'
import { SavedHeadlessTabs } from './saved-headless-tabs'

/** Tab changes that land in the saved layout: main's own where it owns it, the saved session elsewhere. */
export function createLayoutTabEdits(
  deps: Pick<
    SessionTabListsDeps,
    'window' | 'host' | 'records' | 'sessions' | 'agents' | 'layout' | 'chatHost'
  >,
  tabs: SessionTabLists
) {
  const { window, host, records, sessions, agents, layout, chatHost } = deps
  const mainSurfaces = () => startedMainTerminalSurfaces(host.service)
  const applyLayoutCommand: SessionTabLists['editorTabHost']['applyLayoutCommand'] = (command) =>
    layout.applyLayoutCommand(command)

  const publishedHeadlessTabs = new PublishedHeadlessTabs({
    getSnapshot: (worktreeId) => tabs.mobileSessionTabsByWorktree.get(worktreeId),
    publish: (worktreeId, snapshot) => tabs.publishSessionTabs(worktreeId, snapshot),
    hasAuthoritativeWindow: () => window.hasAuthoritativeWindow()
  })

  const mainLayoutTabMoves = new MainLayoutTabMoves({
    mainSurfaces,
    readWorkspace: (worktreeId) => {
      const hostId = sessions.findSessionHostId(worktreeId)
      const partition = hostId ? layout.workspaceLayoutReads.readPartition(hostId) : undefined
      return partition?.layout.workspaces[worktreeId]
    },
    toClientTabs: (snapshot) => tabs.toMobileSessionTabsResult(snapshot),
    applyLayoutCommand,
    getSnapshot: (worktreeId) => tabs.mobileSessionTabsByWorktree.get(worktreeId),
    publish: (worktreeId, snapshot) => tabs.publishSessionTabs(worktreeId, snapshot)
  })

  const mainLayoutRenames = new MainLayoutRenames({
    mainSurfaces,
    livePtyOfHandle: (handle) => records.getLivePtyForHandle(handle)?.pty ?? null,
    liveLeafOfHandle: (handle) => records.getLiveLeafForHandle(handle).leaf,
    getPty: (ptyId) => records.ptysById.get(ptyId),
    touchPtyTabs: (ptyId) => tabs.touchMobileSessionSnapshotsForPty(ptyId),
    applyLayoutCommand,
    getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    homeSessionId: (worktreeId) => botHomeSessionId(host.store, worktreeId),
    ensureChatHost: () => chatHost().ensureStructuredAgentSessionHost()
  })

  const savedHeadlessTabs = new SavedHeadlessTabs({
    getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    setWorkspaceSessionForWorktree: (worktreeId, session) =>
      sessions.setWorkspaceSessionForWorktree(worktreeId, session),
    canSave: () => Boolean(host.store?.parts?.sessionSnapshots?.setWorkspaceSession)
  })

  const queueChatTabChanges = createRuntimeChatTabLayoutQueue({
    store: () => host.store,
    sessionOf: (id) => sessions.getWorkspaceSessionForWorktree(id),
    hostIdOf: (id) => sessions.sessionHostIdOf(id),
    hostIdsForTab: (id, tabId) => sessions.sessionHostIdsOfTab(id, tabId),
    tryHostIdForWorktree: (id) => sessions.findSessionHostId(id),
    ownerPlacementVisibilityFor: (command) => window.ownerPlacementVisibilityFor(command),
    apply: (command, run) => layout.applyLayoutCommand(command, run),
    answerLayoutWrite: (request) => layout.answerLayoutWrite(request)
  })

  const agentTabTitles = new AgentGeneratedTabTitles({
    getStore: () => host.store,
    getTerminalWorktreeIdForPaneKey: (paneKey) => records.getTerminalWorktreeIdForPaneKey(paneKey),
    getWorkspaceSessionHostIdsForTab: (worktreeId, tabId) =>
      sessions.sessionHostIdsOfTab(worktreeId, tabId),
    orchestrationForPaneKey: (paneKey) =>
      agents.agentOrchestrationProjection.getForPaneKey(paneKey),
    apply: applyLayoutCommand
  })

  const editorTabHost: SessionTabLists['editorTabHost'] = {
    getNotifier: () => window.notifier,
    applyLayoutCommand,
    groupFor: (id) => tabs.editorOpenGroupFor(id),
    publishHeadlessTabs: (id) => {
      tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(id, { force: true })
      tabs.notifyMobileSessionTabsChanged(id)
    }
  }

  return {
    publishedHeadlessTabs,
    mainLayoutTabMoves,
    mainLayoutRenames,
    savedHeadlessTabs,
    queueChatTabChanges,
    agentTabTitles,
    editorTabHost
  }
}
