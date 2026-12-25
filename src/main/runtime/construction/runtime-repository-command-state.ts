import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { runtimeVisibleRepos } from '../workspaces/catalog/runtime-visible-catalog'
import { createScopedWorktreeReads } from '../workspaces/catalog/scoped-worktree-row-resolution'
import type { RuntimeWorkspaceCatalog } from '../workspaces/catalog/workspace-catalog'
import type { HostPRCache } from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { repoIdsWithCachedOpenPR } from '../../github/pull-requests/refresh/host-pr-cache-read'
import { RuntimeGitCommands } from '../integrations/git/orca-runtime-git'
import {
  localGitOptionsForTarget,
  requireLocalRuntimeGitRoute
} from '../integrations/git/runtime-git-command-target'
import { localAgentRuntimeTargetForTarget } from '../integrations/git/runtime-git-generation-context'
import type { AiReviewTarget } from '../../ai-review/ai-review-host'
import {
  LazyRuntimeGitHubRepositoryQueryCommands,
  LazyRuntimeHostedReviewCommands,
  LazyRuntimeRepositoryHooksCommands,
  LazyRuntimeRepositoryIssueCommand
} from '../repositories/lazy-runtime-repository-review-commands'
import {
  LazyRuntimeGitLabMutationCommands,
  LazyRuntimeGitLabQueryCommands
} from '../integrations/gitlab/lazy-runtime-gitlab-commands'
import { recordGitLabProjectRecent } from '../../gitlab/projects/gitlab-project-recents'
import {
  LazyRuntimeGitHubIssueCommentCommands,
  LazyRuntimeGitHubProjectCommands,
  LazyRuntimeGitHubReviewMutationCommands,
  LazyRuntimeGitHubReviewQueryCommands
} from '../integrations/github/lazy-runtime-github-review-commands'
import { RuntimeLinearCommandsLoader } from '../integrations/linear/runtime-linear-commands-loader'
import type { RuntimeLinearCommands } from '../integrations/linear/runtime-linear-commands'
import { ClientHostedBrowserRowPublisher } from '../browser/client-pages/client-hosted-browser-row-publication'
import { getRuntimeBrowserPageRegistry } from '../browser/client-pages/runtime-browser-page-registry'
import { getBrowserHostLeaseRegistry } from '../browser-host/leases/browser-host-lease-registry-instance'
import { isWslMoveWorktreeBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import {
  readWorktreeMetaForHost,
  worktreeRowTarget
} from '../../persistence/host-qualified-worktree-meta'
import {
  createBranchSwitchHost,
  storeBackedBranchSwitchSources
} from '../integrations/git/runtime-branch-switch-host'
import type { AgentModelCatalogService } from '../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { OrcaRuntimeWithFileCommands } from './runtime-file-command-state'
import { getWorktreeCreatePrefetchGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { projectGroupHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'

export abstract class OrcaRuntimeWithRepositoryCommands extends OrcaRuntimeWithFileCommands {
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

  protected abstract getExistingTerminalHandlesForPtyId(ptyId: string): string[]
  abstract structuredAgentModelCatalog(): Promise<AgentModelCatalogService | undefined>

  /** The worktree a Review with AI run uses, on this host; SSH hosts this process does not serve throw. */
  async resolveAiReviewTarget(selector: string): Promise<AiReviewTarget> {
    const target = await this.resolveRuntimeGitTarget(selector)
    requireLocalRuntimeGitRoute(target)
    const store = this.requireStore()
    const settings = store.getSettings()
    const instanceId = store.getWorktreeMeta(target.worktree.id)?.instanceId
    return {
      worktreeId: target.worktree.id,
      selector: `id:${target.worktree.id}`,
      ...(instanceId ? { instanceId } : {}),
      cwd: target.worktree.path,
      gitOptions: localGitOptionsForTarget(target),
      agentEnvironment: this.accounts.getCommitMessageAgentEnvironment(),
      agentRuntimeTarget: localAgentRuntimeTargetForTarget(target),
      agentCmdOverrides: settings.agentCmdOverrides,
      hostSettings: settings.aiReview
    }
  }

  abstract notifyBranchRenamed(repoId: string): void
  abstract assertNoLiveChildWorker(ids: string | readonly string[], hostId?: ExecutionHostId): void

  /** Remote views consume raw bytes even with a hidden desktop; resync daemon marks so those streams are never thinned. */
  onRemoteTerminalViewPresenceChanged: ((ptyId: string) => void) | null = null

  protected readonly hostedReviews = new LazyRuntimeHostedReviewCommands({
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    resolveTarget: (args) => this.resolveHostedReviewTarget(args),
    getExecutionOptions: (repo, admissionTier) =>
      this.getHostedReviewExecutionOptions(repo, admissionTier),
    recordCreated: (repoId, number, url) => {
      if (!this.stats || this.stats.hasCountedPR(url)) {
        return
      }
      this.stats.record({
        type: 'pr_created',
        at: Date.now(),
        repoId,
        meta: { prNumber: number, prUrl: url }
      })
    },
    recordPROutcome: (...args) => this.hostPRCache?.record(...args)
  })

  protected abstract hasFreshResolvedWorktreeCache(): boolean
  protected abstract resolveExplicitWorktreeIdScoped(
    ...args: Parameters<RuntimeWorkspaceCatalog['resolveExplicitWorktreeIdScoped']>
  ): ReturnType<RuntimeWorkspaceCatalog['resolveExplicitWorktreeIdScoped']>

  /** Set only on a renderer-less host (orcad), whose served PR reads must fill its own cache. */
  hostPRCache: HostPRCache | null = null

  /** Rows PR cache backfill reads; targeted calls resolve only the requested repos so slow unrelated repos cannot stall them. */
  async listHostPRCacheWorktrees(
    worktreeIds?: readonly string[],
    options?: { includeClosedUnlinked?: boolean }
  ): Promise<{ worktrees: readonly Worktree[]; repos: Repo[] }> {
    const repos = runtimeVisibleRepos(this.store)
    if (worktreeIds === undefined) {
      return { worktrees: await this.listResolvedWorktrees(), repos }
    }
    if (worktreeIds.length === 0) {
      return { worktrees: [], repos: [] }
    }
    if (this.hasFreshResolvedWorktreeCache()) {
      return { worktrees: await this.listResolvedWorktrees(), repos }
    }
    const prCache = this.store?.getGitHubCache?.().pr
    const openPrRepoIds = prCache
      ? repoIdsWithCachedOpenPR(
          repos,
          prCache,
          options?.includeClosedUnlinked ? { includeClosed: true } : undefined
        )
      : null
    const targetRepoIds = new Set<string>()
    const uniqueIds: string[] = []
    const seen = new Set<string>()
    for (const id of worktreeIds) {
      if (seen.has(id)) {
        continue
      }
      seen.add(id)
      const repoId = splitWorktreeId(id)?.repoId
      const meta = this.store
        ? (readWorktreeMetaForHost(this.store, id, LOCAL_EXECUTION_HOST_ID) ??
          this.store.getWorktreeMeta(id))
        : undefined
      // Known metadata without a linked PR needs no Git listing unless its repo has a cached open/draft PR to refresh.
      if (
        meta &&
        (typeof meta.linkedPR !== 'number' || meta.linkedPR <= 0) &&
        (!repoId || !openPrRepoIds?.has(repoId))
      ) {
        continue
      }
      if (repoId) {
        targetRepoIds.add(repoId)
      }
      uniqueIds.push(id)
    }
    if (uniqueIds.length === 0) {
      return { worktrees: [], repos: [] }
    }
    const targetRepos = repos.filter((repo) => targetRepoIds.has(repo.id))
    const reads = createScopedWorktreeReads()
    const resolved = await Promise.all(
      uniqueIds.map((id) =>
        this.resolveExplicitWorktreeIdScoped(id, LOCAL_EXECUTION_HOST_ID, reads)
      )
    )
    return {
      worktrees: resolved.filter((worktree): worktree is NonNullable<typeof worktree> =>
        Boolean(worktree)
      ),
      repos: targetRepos
    }
  }

  protected readonly gitHubRepositoryQueries = new LazyRuntimeGitHubRepositoryQueryCommands({
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getLocalGitArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo)
  })

  protected readonly gitLabQueryCommands = new LazyRuntimeGitLabQueryCommands({
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getLocalGitArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo),
    recordProjectRecent: (projectRef) => {
      if (!this.store?.updateSettings) {
        return
      }
      const store = this.store
      recordGitLabProjectRecent(
        {
          getSettings: () => store.getSettings(),
          updateSettings: (updates) => store.updateSettings?.(updates)
        },
        projectRef.host,
        projectRef.path
      )
    }
  })

  protected readonly gitLabMutationCommands = new LazyRuntimeGitLabMutationCommands({
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getLocalGitArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo)
  })

  protected readonly gitHubReviewQueries = new LazyRuntimeGitHubReviewQueryCommands({
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getLocalGitArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo)
  })

  protected readonly gitHubReviewMutations = new LazyRuntimeGitHubReviewMutationCommands({
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getLocalGitArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo)
  })

  protected readonly gitHubIssueComments = new LazyRuntimeGitHubIssueCommentCommands({
    resolveTarget: (args) => this.resolveHostedReviewTarget(args),
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getLocalGitArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo)
  })

  protected readonly gitHubProjectCommands = new LazyRuntimeGitHubProjectCommands()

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
