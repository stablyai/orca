import type { RuntimeManagedWorktreeQueries } from '../workspaces/catalog/runtime-managed-worktree-queries'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'
import type { LocalProjectGhExecOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { OrcaRuntimeWithPreservedBranchCleanup } from './runtime-host-services'
import { createRuntimeFileWatcherRemoval } from '../workspaces/removal/runtime-file-watcher-removal'
import { resolveChatScratchSelectorFolder } from '../files/chat-scratch-file-root'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import type { Repo } from '../../../shared/repository/repo-types'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import { createRuntimeDiffOpener } from '../files/diff-open-through-layout-owner'
import { createRuntimeEditorFileOpener } from '../files/editor-open-through-layout-owner'
import { resolveNativeChatMediaPath } from '../../native-chat/conversation-files/native-chat-media-path'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  LazyRuntimeFileAccess,
  LazyRuntimeFileMutations,
  LazyRuntimeFileReads,
  LazyRuntimeFileSearch
} from '../files/lazy-runtime-file-commands'
import {
  LazyRuntimeStagedFileSaves,
  LazyRuntimeTerminalArtifacts,
  LazyRuntimeTerminalPathResolver
} from '../files/lazy-runtime-file-transfer-commands'
import { LazyRuntimeFileWatches } from '../files/watch/lazy-runtime-file-watches'
import type { RuntimeFileCommandHost } from '../files/file-command-host'
import { WindowsAntigravityPromptFileTracker } from '../terminal/input/windows-antigravity-prompt-file-tracker'
import { PaneStartFacts } from '../terminal/surface/pane-start-facts'
import { MobileMarkdownTabs } from '../files/paths/runtime-markdown-tab-operations'
import { RuntimeWorkspaceFileTargets } from '../workspaces/workspace-file-session-targets'

export abstract class OrcaRuntimeWithFileCommands extends OrcaRuntimeWithPreservedBranchCleanup {
  protected abstract hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    worktreeId?: string,
    options?: { force?: boolean }
  ): Set<string>
  abstract notifyMobileSessionTabsChanged(worktreeId: string): void
  protected abstract floatingWorkspaceToResolvedWorktree(path: string): ResolvedWorktree
  protected abstract resolveFloatingWorkspacePath(): Promise<string>
  protected abstract resolveKnownWorkspaceFileTarget(
    absolutePath: string,
    executionHostId: ExecutionHostId
  ): Promise<{
    worktree: ResolvedWorktree
    executionHostId: ExecutionHostId
    relativePath: string
  } | null>
  protected abstract isRuntimeWorktreeVisible(
    ...args: Parameters<RuntimeManagedWorktreeQueries['isVisible']>
  ): boolean
  protected abstract buildRuntimeVisibilitySourceMatchersByRepoId(
    ...args: Parameters<RuntimeManagedWorktreeQueries['buildVisibilityMatchers']>
  ): ReturnType<RuntimeManagedWorktreeQueries['buildVisibilityMatchers']>
  abstract resolveTerminalCwd(handle: string): Promise<string | null>
  abstract resolveTerminalFileUriHostname(handle: string): string | null
  protected abstract resolveHostedReviewTarget(args: {
    repoSelector: string
    worktreeSelector?: string
  }): Promise<{
    repo: Repo
    repoPath: string
  }>
  protected abstract getHostedReviewExecutionOptions(
    repo: Repo,
    admissionTier?: GitAdmissionTier
  ):
    | {
        localGitExecOptions: LocalProjectGhExecOptions & {
          admissionTier?: GitAdmissionTier
        }
      }
    | undefined
  protected abstract getLocalGitExecutionOptionArgs(repo: Repo): [] | [LocalProjectGhExecOptions]

  protected readonly runtimeFileTargets = new RuntimeWorkspaceFileTargets({
    getStore: () => this.store,
    requireStore: () => this.requireStore(),
    resolveFolderScope: (selector, options) =>
      this.workspaceSelection.folderLaunchScope(selector, options),
    folderToWorktree: (folder) => this.folderWorkspaceToResolvedWorktree(folder),
    resolveFloatingPath: () => this.resolveFloatingWorkspacePath(),
    floatingToWorktree: (path) => this.floatingWorkspaceToResolvedWorktree(path),
    resolveGitWorktree: (selector, scopedReads) =>
      this.resolveGitWorktreeSelector(selector, undefined, scopedReads),
    peekListedWorktrees: (worktreeId) => {
      const snapshot = this.worktreeCatalog.isFresh() ? this.resolvedWorktrees.peek() : null
      return snapshot
        ? (this.resolvedWorktrees.matchById(snapshot.worktrees, worktreeId) ?? undefined)
        : undefined
    }
  })

  readonly mobileMarkdownTabs = new MobileMarkdownTabs({
    resolveWorktreeId: async (selector) =>
      this.getExplicitSessionWorktreeIdSelector(selector) ??
      (await this.resolveWorkspaceSelector(selector)).id,
    getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    disk: {
      requireStore: () => this.requireStore(),
      getWorkspaceSessionForWorktree: (worktreeId) =>
        this.getWorkspaceSessionForWorktree(worktreeId),
      resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
      callEnvironment: (environmentId, method, params, expectedPairingRevision) =>
        this.callOrchestrationWorkerServer(
          environmentId,
          method,
          params,
          undefined,
          undefined,
          expectedPairingRevision === undefined
            ? undefined
            : { expectedEnvironmentPairingRevision: expectedPairingRevision }
        ),
      environmentPairingRevision: async (environmentId) =>
        (await this.resolveOrchestrationWorkerServer(environmentId)).pairingRevision
    }
  })

  protected resolveRuntimeGitTarget(
    worktreeSelector: string
  ): ReturnType<RuntimeWorkspaceFileTargets['resolveGitTarget']> {
    return this.runtimeFileTargets.resolveGitTarget(worktreeSelector)
  }

  resolveRuntimeFileTarget(
    worktreeSelector: string
  ): ReturnType<RuntimeWorkspaceFileTargets['resolveFileTarget']> {
    return this.runtimeFileTargets.resolveFileTarget(worktreeSelector)
  }

  resolveRuntimeWorkspacePath(workspaceId: string): Promise<string> {
    return this.runtimeFileTargets.resolveWorkspacePath(workspaceId)
  }

  createRuntimeWorkspacePathResolver(): (workspaceId: string) => Promise<string | null> {
    return this.runtimeFileTargets.createWorkspacePathResolver()
  }

  /** See RuntimeFileCommandHost; a runtime with bots records their MEMORY.md saves. */
  beforeEditorSave(_path: string): Promise<((saved: string) => void) | null> {
    return Promise.resolve(null)
  }

  protected readonly runtimeFileCommandHost: RuntimeFileCommandHost = {
    getRuntimeId: () => this.runtimeId,
    beforeEditorSave: (path) => this.beforeEditorSave(path),
    requireStore: () => this.requireStore(),
    resolveRuntimeFileTarget: async (selector) => {
      // Scratch folders are file-only; the general resolver also places chats.
      const scratchFolder = await resolveChatScratchSelectorFolder(selector)
      return scratchFolder
        ? {
            worktree: { ...this.floatingWorkspaceToResolvedWorktree(scratchFolder), id: selector },
            executionHostId: LOCAL_EXECUTION_HOST_ID
          }
        : this.resolveRuntimeFileTarget(selector)
    },
    resolveKnownWorkspaceFileTarget: (absolutePath, executionHostId) =>
      this.resolveKnownWorkspaceFileTarget(absolutePath, executionHostId),
    resolveTerminalCwd: (terminalHandle) => this.resolveTerminalCwd(terminalHandle),
    resolveTerminalFileUriHostname: (terminalHandle) =>
      this.resolveTerminalFileUriHostname(terminalHandle),
    resolveNativeChatMediaPath: (request) => {
      const host = getStructuredAgentSessionHost()
      return resolveNativeChatMediaPath(request, {
        getConversation: (id) => host?.deps.store.getConversation(id),
        getSessionTabId: (id) => host?.getSessionTabId(id),
        providerRows: (tabId) => this.getAgentProviderSessionRows(tabId)
      })
    },
    resolveRuntimeGitTarget: (selector) => this.resolveRuntimeGitTarget(selector),
    openFile: createRuntimeEditorFileOpener({
      getNotifier: () => this.notifier,
      applyLayoutCommand: (command) => this.applyLayoutCommand(command),
      groupFor: (id) => this.editorOpenGroupFor(id),
      publishHeadlessTabs: (id) => {
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(id, { force: true })
        this.notifyMobileSessionTabsChanged(id)
      }
    }),
    openDiff: createRuntimeDiffOpener({
      getNotifier: () => this.notifier,
      applyLayoutCommand: (command) => this.applyLayoutCommand(command),
      groupFor: (id) => this.editorOpenGroupFor(id),
      publishHeadlessTabs: (id) => {
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(id, { force: true })
        this.notifyMobileSessionTabsChanged(id)
      }
    })
  }

  protected readonly fileSearch = new LazyRuntimeFileSearch(this.runtimeFileCommandHost)

  protected readonly terminalArtifacts = new LazyRuntimeTerminalArtifacts(
    this.runtimeFileCommandHost
  )

  protected readonly fileAccess = new LazyRuntimeFileAccess(this.runtimeFileCommandHost)

  protected readonly fileReads = new LazyRuntimeFileReads(this.runtimeFileCommandHost)

  protected readonly fileMutations = new LazyRuntimeFileMutations(this.runtimeFileCommandHost)

  protected readonly stagedFileSaveCommands = new LazyRuntimeStagedFileSaves(
    this.runtimeFileCommandHost
  )

  protected readonly windowsAntigravityPromptFiles = new WindowsAntigravityPromptFileTracker()

  protected readonly fileWatches = new LazyRuntimeFileWatches(this.runtimeFileCommandHost)

  protected readonly terminalPaths = new LazyRuntimeTerminalPathResolver(
    this.runtimeFileCommandHost,
    this.terminalArtifacts
  )

  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>

  /** `ref` is the terminal whose title changed or the pane key whose start facts did. */
  protected abstract markPaneLiveTitlesDirty(ref: string): void

  protected abstract editorOpenGroupFor(worktreeId: string): string | undefined

  protected readonly fileWatcherRemoval = createRuntimeFileWatcherRemoval(this.fileWatches)

  closeFileWatchersForRemoval = this.fileWatcherRemoval.close

  restoreFileWatchersAfterFailedRemoval = this.fileWatcherRemoval.restore

  forgetFileWatchersAfterRemoval = this.fileWatcherRemoval.forget

  acquireFileWatcherRemoval = this.fileWatcherRemoval.acquire

  protected readonly paneStarts = new PaneStartFacts((ref) => this.markPaneLiveTitlesDirty(ref))

  // Workspaces whose Setup tab opened before the agent tab that belongs ahead of it.
  protected readonly workspacesAwaitingAgentTab = new Set<string>()
}
