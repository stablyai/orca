import type { Repo } from '../../../shared/repository/repo-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { HostPRCache } from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { RuntimeGitCommands } from '../integrations/git/orca-runtime-git'
import { aiReviewTargetFor } from '../integrations/git/ai-review-target'
import type { AiReviewTarget } from '../../ai-review/ai-review-host'
import {
  LazyRuntimeRepositoryHooksCommands,
  LazyRuntimeRepositoryIssueCommand
} from '../repositories/lazy-runtime-repository-review-commands'
import { RuntimeLinearCommandsLoader } from '../integrations/linear/runtime-linear-commands-loader'
import type { RuntimeLinearCommands } from '../integrations/linear/runtime-linear-commands'
import { ClientHostedBrowserRowPublisher } from '../browser/client-pages/client-hosted-browser-row-publication'
import { getRuntimeBrowserPageRegistry } from '../browser/client-pages/runtime-browser-page-registry'
import { getBrowserHostLeaseRegistry } from '../browser-host/leases/browser-host-lease-registry-instance'
import { isWslMoveWorktreeBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { worktreeRowTarget } from '../../persistence/host-qualified-worktree-meta'
import {
  createBranchSwitchHost,
  storeBackedBranchSwitchSources
} from '../integrations/git/runtime-branch-switch-host'
import type { AgentModelCatalogService } from '../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { RuntimeHostServices } from './runtime-host-services'
import { MobileMarkdownTabs } from '../files/paths/runtime-markdown-tab-operations'
import { RuntimeFileCommands } from '../files/runtime-file-commands'
import { RuntimeReviewCommands } from '../repositories/runtime-review-commands'
import { listHostPRCacheWorktrees } from '../workspaces/catalog/host-pr-cache-worktrees'
import type { RuntimeManagedWorktreeQueries } from '../workspaces/catalog/runtime-managed-worktree-queries'
import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'
import type { LocalProjectGhExecOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { createRuntimeFileWatcherRemoval } from '../workspaces/removal/runtime-file-watcher-removal'
import { resolveChatScratchSelectorFolder } from '../files/chat-scratch-file-root'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import { createRuntimeDiffOpener } from '../files/diff-open-through-layout-owner'
import { createRuntimeEditorFileOpener } from '../files/editor-open-through-layout-owner'
import { resolveNativeChatMediaPath } from '../../native-chat/conversation-files/native-chat-media-path'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { WindowsAntigravityPromptFileTracker } from '../terminal/input/windows-antigravity-prompt-file-tracker'
import { getWorktreeCreatePrefetchGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { projectGroupHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'

/** The commands clients run in a workspace: files, Git, reviews and Linear. */
export abstract class RuntimeWorkspaceCommands extends RuntimeHostServices {
  protected abstract hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    worktreeId?: string,
    options?: { force?: boolean }
  ): Set<string>
  abstract notifyMobileSessionTabsChanged(worktreeId: string): void
  protected abstract floatingWorkspaceToResolvedWorktree(path: string): ResolvedWorktree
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

  /** See RuntimeFileCommandHost: a bot's MEMORY.md saves are recorded. */
  abstract beforeEditorSave(path: string): Promise<((saved: string) => void) | null>

  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>

  protected abstract editorOpenGroupFor(worktreeId: string): string | undefined

  private readonly editorTabHost = {
    getNotifier: () => this.notifier,
    applyLayoutCommand: (command: WindowLayoutCommand) => this.applyLayoutCommand(command),
    groupFor: (id: string) => this.editorOpenGroupFor(id),
    publishHeadlessTabs: (id: string) => {
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(id, { force: true })
      this.notifyMobileSessionTabsChanged(id)
    }
  }

  protected readonly files = new RuntimeFileCommands({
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
    openFile: createRuntimeEditorFileOpener(this.editorTabHost),
    openDiff: createRuntimeDiffOpener(this.editorTabHost)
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

  protected readonly windowsAntigravityPromptFiles = new WindowsAntigravityPromptFileTracker()

  private readonly fileWatcherRemoval = createRuntimeFileWatcherRemoval(this.files.watches)

  closeFileWatchersForRemoval = this.fileWatcherRemoval.close

  restoreFileWatchersAfterFailedRemoval = this.fileWatcherRemoval.restore

  forgetFileWatchersAfterRemoval = this.fileWatcherRemoval.forget

  acquireFileWatcherRemoval = this.fileWatcherRemoval.acquire

  // Workspaces whose Setup tab opened before the agent tab that belongs ahead of it.
  protected readonly workspacesAwaitingAgentTab = new Set<string>()

  protected readonly gitCommands = new RuntimeGitCommands({
    resolveRuntimeGitTarget: (selector) => this.resolveRuntimeGitTarget(selector),
    getFolderDiffCatalog: () => this.requireStore(),
    getRuntimeSettings: () => this.requireStore().getSettings(),
    getCommitMessageAgentEnvironment: () => this.accounts.getCommitMessageAgentEnvironment(),
    getStructuredAgentModelCatalog: () => this.structuredAgentModelCatalog(),
    // Override the resolver's one-second linked-issue cache so template generation sees link/unlink immediately.
    getWorktreeLinkedIssue: (worktreeId) => {
      const store = this.store
      // Unreadable means unknown: undefined retains cached linkedIssue; null would suppress it.
      if (!store?.getWorktreeMeta) {
        return undefined
      }
      return store.getWorktreeMeta(worktreeId)?.linkedIssue ?? null
    },
    getWorktreeLinkedIssueMeta: (worktreeId) => {
      const store = this.store
      if (!store?.getWorktreeMeta) {
        return undefined
      }
      const meta = store.getWorktreeMeta(worktreeId)
      return meta
        ? {
            linkedIssue: meta.linkedIssue,
            linkedGitLabIssue: meta.linkedGitLabIssue,
            linkedWorkItem: meta.linkedWorkItem,
            linkedItems: meta.linkedItems
          }
        : null
    },
    // #17828/#17842: materialized git-sync has no store; persist remoteCreated here for orphan cleanup.
    persistMaterializedPushTarget: (worktree, pushTarget) => {
      const store = this.store
      const target = store ? worktreeRowTarget(store, worktree) : undefined
      if (!store || !target || isWslMoveWorktreeBlocked(target.id, target.hostId)) {
        return
      }
      store.setWorktreeMeta(target, { pushTarget })
      this.invalidateResolvedWorktreeCache()
    },
    ...createBranchSwitchHost({
      getStore: () => this.store,
      readAgentRows: () => this.getAgentStatusSnapshotFn?.() ?? [],
      readAgentPaneRows: (paneKey) => this.getAgentStatusSnapshotForPaneFn?.(paneKey) ?? [],
      ptys: () => this.ptysById.values(),
      paneOf: (pty) => this.paneOfPty(pty),
      terminalHandlesOf: (ptyId) => this.getExistingTerminalHandlesForPtyId(ptyId),
      hasSyncedTab: (tabId) => this.tabs.has(tabId),
      ...storeBackedBranchSwitchSources(() => this.store),
      probeProcess: (paneKey) => this.checkHookAgentPresenceFn?.(paneKey) ?? Promise.resolve(null),
      notifyBranchChanged: (repoId) => this.notifyBranchRenamed(repoId)
    })
  })

  abstract structuredAgentModelCatalog(): Promise<AgentModelCatalogService | undefined>

  /** The worktree a Review with AI run uses, on this host. */
  async resolveAiReviewTarget(selector: string): Promise<AiReviewTarget> {
    return aiReviewTargetFor(
      await this.resolveRuntimeGitTarget(selector),
      this.requireStore(),
      this.accounts.getCommitMessageAgentEnvironment()
    )
  }

  abstract notifyBranchRenamed(repoId: string): void
  abstract assertNoLiveChildWorker(ids: string | readonly string[], hostId?: ExecutionHostId): void

  /** Remote views consume raw bytes even with a hidden desktop; resync daemon marks so those streams are never thinned. */
  onRemoteTerminalViewPresenceChanged: ((ptyId: string) => void) | null = null

  /** Set only on a renderer-less host (orcad), whose served PR reads must fill its own cache. */
  hostPRCache: HostPRCache | null = null

  listHostPRCacheWorktrees(
    worktreeIds?: readonly string[],
    options?: { includeClosedUnlinked?: boolean }
  ): ReturnType<typeof listHostPRCacheWorktrees> {
    return listHostPRCacheWorktrees(this.store, this.worktreeCatalog, worktreeIds, options)
  }

  protected readonly reviews = new RuntimeReviewCommands({
    getStore: () => this.store,
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getLocalGitArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo),
    resolveTarget: (args) => this.resolveHostedReviewTarget(args),
    getExecutionOptions: (repo, admissionTier) =>
      this.getHostedReviewExecutionOptions(repo, admissionTier),
    getStats: () => this.stats,
    getPRCache: () => this.hostPRCache
  })

  protected readonly repositoryHooks = new LazyRuntimeRepositoryHooksCommands({
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    resolveProjectGroupOwner: (groupId) => {
      const group = this.store?.getProjectGroups().find((entry) => entry.id === groupId)
      return group ? projectGroupHookOwner(group) : null
    },
    readCreateSourceHooks: async (repo, source) => {
      const { readCreateSourceSetupHooks } =
        await import('../../workspace-hooks/create-source-setup-hooks')
      return readCreateSourceSetupHooks({
        repo,
        source,
        runtime: this.remoteFetches,
        gitOptions: getWorktreeCreatePrefetchGitOptions(this.requireStore(), repo)
      })
    }
  })

  protected readonly repositoryIssueCommand = new LazyRuntimeRepositoryIssueCommand({
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getLocalGitArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo),
    getStore: () => this.store
  })

  protected readonly clientHostedBrowserRows = new ClientHostedBrowserRowPublisher({
    listClientPages: (worktreeId) => getRuntimeBrowserPageRegistry(this).pagesOf(worktreeId),
    getClientPage: (browserPageId) => getRuntimeBrowserPageRegistry(this).getPage(browserPageId),
    hasLivePlacement: (browserPageId) =>
      getBrowserHostLeaseRegistry(this).getPlacement(browserPageId) !== undefined,
    resolveDeviceName: (pairedDeviceId) => this.getPairedDeviceNameFn(pairedDeviceId),
    isOwnerDevice: (pairedDeviceId) => this.botShareDevices?.isOwnerDevice(pairedDeviceId) ?? false,
    getEmitter: () => {
      const notifier = this.notifier
      const send = notifier?.clientHostedBrowserRowsChanged
      return send ? (event) => send.call(notifier, event) : null
    }
  })

  /** Host rows follow which computers are the owner's: re-read once pairing loads or devices change. */
  republishClientHostedBrowserRows(): void {
    this.clientHostedBrowserRows.publishAll()
  }

  private readonly linearCommandsLoader = new RuntimeLinearCommandsLoader({
    getStore: () => this.store,
    showTerminal: (handle) => this.showTerminal(handle),
    resolveWorkspaceSelector: (selector) => this.resolveWorkspaceSelector(selector),
    listResolvedWorktrees: () => this.listResolvedWorktrees(),
    emitClientEvent: (event) => this.emitClientEvent(event)
  })

  loadLinearCommands(): Promise<RuntimeLinearCommands> {
    return this.linearCommandsLoader.load()
  }
}
