import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { resolveNativeChatMediaPath } from '../../native-chat/conversation-files/native-chat-media-path'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeCommandsDeps } from '../construction/runtime-commands-contract'
import { TabListFileOpen } from '../session-tabs/person/tab-list-file-open'
import type { RuntimeWorkspaceFileTargets } from '../workspaces/workspace-file-session-targets'
import { resolveChatScratchSelectorFolder } from './chat-scratch-file-root'
import { createRuntimeDiffOpener } from './diff-open-through-layout-owner'
import {
  createRuntimeEditorFileOpener,
  openEditorFileThroughLayoutOwner
} from './editor-open-through-layout-owner'
import { MobileMarkdownTabs } from './paths/runtime-markdown-tab-operations'
import { RuntimeFileCommands } from './runtime-file-commands'

type RuntimeFileControls = {
  files: RuntimeFileCommands
  mobileMarkdownTabs: MobileMarkdownTabs
  tabListFiles: TabListFileOpen
}

/** Wires the commands that read, save and open a workspace's files. */
export function createRuntimeFileControls(
  deps: RuntimeCommandsDeps,
  targets: RuntimeWorkspaceFileTargets
): RuntimeFileControls {
  const files = createFileCommands(deps, targets)
  return {
    files,
    mobileMarkdownTabs: createMobileMarkdownTabs(deps, targets),
    tabListFiles: createTabListFileOpen(deps, files)
  }
}

function createFileCommands(
  { host, catalog, queries, agents, tabs, workspaces }: RuntimeCommandsDeps,
  targets: RuntimeWorkspaceFileTargets
): RuntimeFileCommands {
  return new RuntimeFileCommands({
    getRuntimeId: () => host.runtimeId,
    beforeEditorSave: (path) => workspaces().beforeEditorSave(path),
    requireStore: () => host.requireStore(),
    resolveRuntimeFileTarget: async (selector) => {
      // Scratch folders are file-only; the general resolver also places chats.
      const scratchFolder = await resolveChatScratchSelectorFolder(selector)
      return scratchFolder
        ? {
            worktree: {
              ...catalog.floatingWorkspaceToResolvedWorktree(scratchFolder),
              id: selector
            },
            executionHostId: LOCAL_EXECUTION_HOST_ID
          }
        : targets.resolveFileTarget(selector)
    },
    resolveKnownWorkspaceFileTarget: (absolutePath, executionHostId) =>
      catalog.resolveKnownWorkspaceFileTarget(absolutePath, executionHostId),
    resolveTerminalCwd: (terminalHandle) => queries.resolveTerminalCwd(terminalHandle),
    resolveTerminalFileUriHostname: (terminalHandle) =>
      queries.resolveTerminalFileUriHostname(terminalHandle),
    resolveNativeChatMediaPath: (request) => {
      const chatHost = getStructuredAgentSessionHost()
      return resolveNativeChatMediaPath(request, {
        getConversation: (id) => chatHost?.deps.store.getConversation(id),
        getSessionTabId: (id) => chatHost?.tabs.getSessionTabId(id),
        providerRows: (tabId) => agents.getAgentProviderSessionRows(tabId)
      })
    },
    resolveRuntimeGitTarget: (selector) => targets.resolveGitTarget(selector),
    openFile: createRuntimeEditorFileOpener(tabs.editorTabHost),
    openDiff: createRuntimeDiffOpener(tabs.editorTabHost)
  })
}

function createMobileMarkdownTabs(
  { host, catalog, sessions, tabs, orchestration, workspaces }: RuntimeCommandsDeps,
  targets: RuntimeWorkspaceFileTargets
): MobileMarkdownTabs {
  return new MobileMarkdownTabs({
    resolveWorktreeId: async (selector) =>
      catalog.getExplicitSessionWorktreeIdSelector(selector) ??
      (await catalog.resolveWorkspaceSelector(selector)).id,
    getSnapshot: (worktreeId) => tabs.mobileSessionTabsByWorktree.get(worktreeId),
    disk: {
      beforeEditorSave: (path) => workspaces().beforeEditorSave(path),
      requireStore: () => host.requireStore(),
      getWorkspaceSessionForWorktree: (worktreeId) =>
        sessions.getWorkspaceSessionForWorktree(worktreeId),
      resolveRuntimeFileTarget: (selector) => targets.resolveFileTarget(selector),
      callEnvironment: (environmentId, method, params, expectedPairingRevision) =>
        orchestration.callOrchestrationWorkerServer(
          environmentId,
          method,
          params,
          undefined,
          undefined,
          { relayed: true, expectedEnvironmentPairingRevision: expectedPairingRevision }
        ),
      environmentPairingRevision: async (environmentId) =>
        (await orchestration.resolveOrchestrationWorkerServer(environmentId)).pairingRevision
    }
  })
}

function createTabListFileOpen(
  { host, catalog, layout, tabs, tabEdits }: RuntimeCommandsDeps,
  files: RuntimeFileCommands
): TabListFileOpen {
  return new TabListFileOpen(
    {
      getBots: () => host.store?.getBots() ?? [],
      resolveWorkspace: (selector) => catalog.resolveWorkspaceSelector(selector),
      openInWindow: (selector, { relativePath, mode, oldPath }) =>
        mode === 'diff'
          ? files.access.openMobileDiff(selector, relativePath, false, 'caller', oldPath)
          : files.access.openMobileFile(selector, relativePath, 'caller'),
      openInLayout: (opening) =>
        openEditorFileThroughLayoutOwner(
          {
            applyLayoutCommand: (command) => layout.applyLayoutCommand(command),
            groupFor: (id) => tabs.editorOpenGroupFor(id),
            openInWindow: () => {
              throw new Error('renderer_unavailable')
            }
          },
          opening
        ),
      republishFromSaved: (list) => {
        tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list, { force: true })
        tabs.notifyMobileSessionTabsChanged(list)
      },
      getRows: (list) => tabs.mobileSessionTabsByWorktree.get(list),
      listTabs: (...list) => tabs.listMobileSessionTabs(...list),
      showToCaller: (worktreeId, tabId, caller) =>
        tabEdits.activateMobileSessionTab(`id:${worktreeId}`, tabId, undefined, {
          person: caller.person,
          navigation: 'caller',
          clientNavigationId: caller.clientNavigationId
        })
    },
    tabs.teammateWorkspaceFrames
  )
}
