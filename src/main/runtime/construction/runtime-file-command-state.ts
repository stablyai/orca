import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'
import type { LocalProjectGhExecOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { OrcaRuntimeWithPreservedBranchCleanup } from './runtime-host-services'
import { createRuntimeFileWatcherRemoval } from '../workspaces/removal/runtime-file-watcher-removal'
import { resolveChatScratchSelectorFolder } from '../files/chat-scratch-file-root'
import type { RuntimeStore } from './runtime-store-contract'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeRepoSelector } from '../workspaces/catalog/runtime-repo-selector'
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

export abstract class OrcaRuntimeWithFileCommands extends OrcaRuntimeWithPreservedBranchCleanup {
  protected abstract hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    worktreeId?: string,
    options?: { force?: boolean }
  ): Set<string>
  abstract notifyMobileSessionTabsChanged(worktreeId: string): void
  abstract resolveRuntimeFileTarget(worktreeSelector: string): Promise<{
    worktree: ResolvedWorktree
    executionHostId: ExecutionHostId
  }>
  protected abstract floatingWorkspaceToResolvedWorktree(path: string): ResolvedWorktree
  protected abstract resolveKnownWorkspaceFileTarget(
    absolutePath: string,
    executionHostId: ExecutionHostId
  ): Promise<{
    worktree: ResolvedWorktree
    executionHostId: ExecutionHostId
    relativePath: string
  } | null>
  abstract resolveTerminalCwd(handle: string): Promise<string | null>
  abstract resolveTerminalFileUriHostname(handle: string): string | null
  protected abstract resolveRuntimeGitTarget(worktreeSelector: string): Promise<{
    worktree: ResolvedWorktree
    repo?: Repo
    executionHostId: ExecutionHostId
    localGitOptions?: {
      wslDistro?: string
    }
  }>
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

  abstract requireStore(): RuntimeStore

  protected abstract resolveRepoSelector(selector: RuntimeRepoSelector): Promise<Repo>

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

  protected abstract editorOpenGroupFor(worktreeId: string): string | undefined

  protected readonly fileWatcherRemoval = createRuntimeFileWatcherRemoval(this.fileWatches)

  closeFileWatchersForRemoval = this.fileWatcherRemoval.close

  restoreFileWatchersAfterFailedRemoval = this.fileWatcherRemoval.restore

  forgetFileWatchersAfterRemoval = this.fileWatcherRemoval.forget

  acquireFileWatcherRemoval = this.fileWatcherRemoval.acquire

  abstract assertAgentSessionStoreWritable(): Promise<void>
  abstract rekeyMigratedWorkspaceSessions(
    worktreeIds: readonly (readonly [string, string])[]
  ): Promise<{ incomplete: boolean }>
  protected abstract orchestrationDbPath(): string
  abstract notifyWorktreeFolderRenamed(
    repoId: string,
    oldWorktreeId: string,
    newWorktreeId: string
  ): void
  protected async executeRepoRelocation(
    resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>,
    repoSelector: RuntimeRepoSelector,
    newPath: string,
    options?: { force?: boolean }
  ): Promise<Repo> {
    const { RuntimeRepositoryRelocationController } =
      await import('../repositories/runtime-repository-relocation-controller')
    return await new RuntimeRepositoryRelocationController({
      getStore: () => this.store,
      resolveRepo,
      assertAgentSessionStoreWritable: () => this.assertAgentSessionStoreWritable(),
      rekeyMigratedWorkspaceSessions: (pairs) => this.rekeyMigratedWorkspaceSessions(pairs),
      getOrchestrationDbPath: () => this.orchestrationDbPath(),
      forgetTerminalTopology: (repoId) => this.terminalTopologyRevisionByRepoId.delete(repoId),
      terminalMutationLock: this.terminalMutationLock,
      stopTerminalsForWorktree: (...args) => this.stopTerminalsForWorktree(...args),
      invalidateResolvedWorktrees: () => this.invalidateResolvedWorktreeCache(),
      invalidateWorktreeScan: (repoId) => this.invalidateWorktreeScanCacheForRepo(repoId),
      notifyReposChanged: () => this.notifyReposChanged(),
      notifyWorktreeFolderRenamed: (repoId, oldId, newId) =>
        this.notifyWorktreeFolderRenamed(repoId, oldId, newId)
    }).relocate(repoSelector, newPath, options)
  }
}
