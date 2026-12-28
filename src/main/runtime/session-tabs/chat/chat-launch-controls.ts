import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { ConversationInOtherTerminal } from '../../terminal/launch/conversation-in-other-terminal'
import { MobileChatForkCreation } from '../../terminal/launch/mobile-terminal-chat-fork-create'
import type { ChatTabsDeps } from './chat-tabs-contract'
import { ModelCatalogWorkspaceFolder } from './model-catalog-workspace-folder'

export type ChatLaunchControls = {
  modelCatalogWorkspaceFolder: ModelCatalogWorkspaceFolder
  conversationInOtherTerminal: ConversationInOtherTerminal
  mobileChatForks: MobileChatForkCreation
}

/** Wires what a chat's agent needs before it starts: its folder, no second writer, and a phone's fork. */
export function createChatLaunchControls(deps: ChatTabsDeps): ChatLaunchControls {
  return {
    modelCatalogWorkspaceFolder: createModelCatalogFolder(deps),
    conversationInOtherTerminal: createConversationInOtherTerminal(deps),
    mobileChatForks: createMobileChatForks(deps)
  }
}

function createModelCatalogFolder({
  catalog,
  chatHost,
  commands
}: ChatTabsDeps): ModelCatalogWorkspaceFolder {
  const { workspaceSelection } = catalog
  return new ModelCatalogWorkspaceFolder(
    {
      resolveFileTarget: (selector) => commands().resolveRuntimeFileTarget(selector),
      targetOf: (worktree) => commands().runtimeFileTargets.forWorktree(worktree),
      resolveFolder: (selector) => workspaceSelection.resolveFolder(selector),
      folderToWorktree: (folder) => catalog.folderWorkspaceToResolvedWorktree(folder),
      folderConnectionId: (folder) => workspaceSelection.folderConnectionId(folder),
      explicitWorktreeId: (selector) => catalog.getValidatedExplicitWorktreeIdSelector(selector),
      selectRepos: (selector) => catalog.workspaceSelectors.selectRepos(selector),
      resolveScopedId: (id) => catalog.worktreeCatalog.resolveScopedId(id, LOCAL_EXECUTION_HOST_ID),
      buildWorktree: (worktreeId) => catalog.worktreeCatalog.fromId(worktreeId)
    },
    chatHost.structuredSessionLocations
  )
}

function createConversationInOtherTerminal({
  mainSurfaces,
  host,
  records,
  ptyHost,
  agents,
  launches
}: ChatTabsDeps): ConversationInOtherTerminal {
  return new ConversationInOtherTerminal({
    getAgentRowsForProviderSession: (agent, session) =>
      agents.getAgentRowsForProviderSession(agent, session),
    getPtyForPane: (paneKey) => records.getPtyRecordForPaneKey(paneKey),
    getSavedLayoutPtys: (paneKey) => mainSurfaces.ptysForPane(paneKey),
    readProcessStartedAt: (ptyId, incarnationId) =>
      records.terminalRunFacts.readProcessStartedAt(ptyId, incarnationId),
    getLaunchResult: (ptyId) => launches().getTerminalLaunchResult(ptyId),
    readPaneAgentIdentity: (paneKey) => agents.readPaneAgentIdentity(paneKey),
    probePtyLiveness: (ptyId) => ptyHost.ptyController?.probePtyLiveness?.(ptyId),
    checkHookAgentPresence: (paneKey, exitedSince) =>
      host.inputs.checkHookAgentPresence?.(paneKey, exitedSince)
  })
}

function createMobileChatForks({
  window,
  host,
  records,
  sessions,
  tabs,
  chatHost,
  launches,
  mobileTerminals,
  commands
}: ChatTabsDeps): MobileChatForkCreation {
  return new MobileChatForkCreation({
    getStore: () => host.store,
    ensureStructuredAgentSessionHost: () => chatHost.ensureStructuredAgentSessionHost(),
    prepareSessionResume: (args) => commands().aiVault.prepare(args),
    assertStableReadyGraph: (graphEpoch) => window.graphAuthority.assertStableReady(graphEpoch),
    readMobileTabs: (list) => tabs.mobileSessionTabsByWorktree.get(list),
    resolveAgentLaunchRuntime: (workspace, agent) =>
      launches().resolveAgentLaunchRuntime(workspace, agent),
    getAvailableAuthoritativeWindowId: () => window.graphAuthority.liveWindowId(),
    getWorkspaceSession: (list) => sessions.getWorkspaceSessionForWorktree(list),
    createOwnedTerminal: (...args) =>
      mobileTerminals().createRuntimeOwnedMobileSessionTerminal(...args),
    getLivePty: (handle) => records.getLivePtyForHandle(handle)?.pty,
    getNotifier: () => window.notifier
  })
}
