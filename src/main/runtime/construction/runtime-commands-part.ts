import type { FeatureInteractionId } from '#shared/feature-education/interactions/feature-interaction-catalog'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { HostPRCache } from '../../github/pull-requests/refresh/host-pr-cache-backfill'
// Keeps the host list's epoch following sign-ins while chat MCP launch code stays lazy.
import '../../mcp-servers/mcp-host-list-epoch-sync'
import { onMcpHostListSignInChanged } from '../../mcp-servers/mcp-host-list-sign-in'
import { RuntimeArtifactController } from '../artifacts/runtime-artifact-controller'
import { RuntimeClientUi } from '../client/runtime-client-ui'
import { RuntimeClientSettingsController } from '../client/settings/runtime-client-settings'
import { createRuntimeFileControls } from '../files/create-runtime-file-controls'
import type { MobileMarkdownTabs } from '../files/paths/runtime-markdown-tab-operations'
import type { RuntimeFileCommands } from '../files/runtime-file-commands'
import { AdvertisedRuntimeCapabilities } from '../hosts/advertised-runtime-capabilities'
import { createRuntimeAutomations } from '../integrations/automations/create-runtime-automations'
import type { RuntimeAutomationCommandSurface } from '../integrations/automations/runtime-automation-command-surface'
import type { RuntimeAutomationController } from '../integrations/automations/runtime-automation-controller'
import type { AiReviewTarget } from '../../ai-review/ai-review-host'
import { aiReviewTargetFor } from '../integrations/git/ai-review-target'
import { createRuntimeGitCommands } from '../integrations/git/create-runtime-git-commands'
import type { RuntimeGitCommands } from '../integrations/git/orca-runtime-git'
import type { RuntimeLinearCommands } from '../integrations/linear/runtime-linear-commands'
import { RuntimeLinearCommandsLoader } from '../integrations/linear/runtime-linear-commands-loader'
import { createRuntimeSkillCommands } from '../integrations/skill/create-runtime-skill-commands'
import type { RuntimeSkillCommandOwner } from '../integrations/skill/runtime-skill-command-contract'
import { createRepositoryControls } from '../repositories/create-repository-controls'
import type {
  LazyRuntimeRepositoryHooksCommands,
  LazyRuntimeRepositoryIssueCommand
} from '../repositories/lazy-runtime-repository-review-commands'
import type { RuntimeReviewCommands } from '../repositories/runtime-review-commands'
import type { TabListFileOpen } from '../session-tabs/person/tab-list-file-open'
import { createLazyMobileSpeechOwners } from '../speech/lazy-mobile-speech-owners'
import { listHostPRCacheWorktrees } from '../workspaces/catalog/host-pr-cache-worktrees'
import {
  createKnownWorkspaceFileLookup,
  createWorkspaceFileTargets
} from '../workspaces/create-workspace-file-targets'
import type { RuntimeWorkspaceFileTargetLookup } from '../workspaces/known-workspace-file-target'
import { RuntimeWorkspacePortCommands } from '../workspaces/ports/runtime-workspace-port-commands'
import { createRuntimeFileWatcherRemoval } from '../workspaces/removal/runtime-file-watcher-removal'
import type { RuntimeWorkspaceFileTargets } from '../workspaces/workspace-file-session-targets'
import { LazyRuntimeAiVaultCommands } from './lazy-runtime-host-controllers'
import { agentCliAutoUpdate } from './runtime-agent-cli-auto-update'
import type { RuntimeCommands, RuntimeCommandsDeps } from './runtime-commands-contract'

export class RuntimeCommandsPart implements RuntimeCommands {
  readonly runtimeFileTargets: RuntimeWorkspaceFileTargets
  readonly workspaceFileTargets: RuntimeWorkspaceFileTargetLookup
  readonly files: RuntimeFileCommands
  readonly mobileMarkdownTabs: MobileMarkdownTabs
  readonly tabListFiles: TabListFileOpen
  readonly closeFileWatchersForRemoval: RuntimeCommands['closeFileWatchersForRemoval']
  readonly acquireFileWatcherRemoval: RuntimeCommands['acquireFileWatcherRemoval']

  readonly gitCommands: RuntimeGitCommands
  readonly reviews: RuntimeReviewCommands
  readonly repositoryHooks: LazyRuntimeRepositoryHooksCommands
  readonly repositoryIssueCommand: LazyRuntimeRepositoryIssueCommand
  /** Set only on a renderer-less host (orcad), whose served PR reads must fill its own cache. */
  hostPRCache: HostPRCache | null = null

  readonly clientSettings: RuntimeClientSettingsController
  readonly skillCommands: RuntimeSkillCommandOwner
  readonly automation: RuntimeAutomationController
  readonly automations: RuntimeAutomationCommandSurface

  readonly artifacts = new RuntimeArtifactController(() => this.deps.host.store?.getSettings?.())
  readonly mobileSpeechOwners = createLazyMobileSpeechOwners(() => this.deps.host.store)
  readonly aiVault = new LazyRuntimeAiVaultCommands(
    () => this.deps.host.inputs.prepareAiVaultSessionResume
  )
  readonly agentCliAutoUpdate = agentCliAutoUpdate
  readonly advertisedCapabilities = new AdvertisedRuntimeCapabilities()
  readonly clientUi = new RuntimeClientUi({
    getStore: () => this.deps.host.store,
    getWindowId: () => this.deps.window.authoritativeWindowId
  })
  readonly workspacePorts = new RuntimeWorkspacePortCommands({
    requireStore: () => this.deps.host.requireStore(),
    listResolvedWorktrees: () => this.deps.catalog.listResolvedWorktrees(),
    resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector)
  })
  // A sign-in finishing, failing to start or getting lost changes a row outside mcpServers.* calls.
  readonly stopMcpServerSignInWatch = onMcpHostListSignInChanged((meta) =>
    this.deps.events.notifyMcpServersChanged(meta)
  )

  private readonly linearCommandsLoader = new RuntimeLinearCommandsLoader({
    getStore: () => this.deps.host.store,
    showTerminal: (handle) => this.deps.queries.showTerminal(handle),
    resolveWorkspaceSelector: (selector) => this.deps.catalog.resolveWorkspaceSelector(selector),
    listResolvedWorktrees: () => this.deps.catalog.listResolvedWorktrees(),
    emitClientEvent: (event) => this.deps.events.emitClientEvent(event)
  })

  constructor(private readonly deps: RuntimeCommandsDeps) {
    this.runtimeFileTargets = createWorkspaceFileTargets(deps)
    this.workspaceFileTargets = createKnownWorkspaceFileLookup(deps)
    const fileControls = createRuntimeFileControls(deps, this.runtimeFileTargets)
    this.files = fileControls.files
    this.mobileMarkdownTabs = fileControls.mobileMarkdownTabs
    this.tabListFiles = fileControls.tabListFiles
    const watcherRemoval = createRuntimeFileWatcherRemoval(this.files.watches)
    this.closeFileWatchersForRemoval = watcherRemoval.close
    this.acquireFileWatcherRemoval = watcherRemoval.acquire

    this.gitCommands = createRuntimeGitCommands(deps, this.runtimeFileTargets)
    const repositories = createRepositoryControls(deps, () => this.hostPRCache)
    this.reviews = repositories.reviews
    this.repositoryHooks = repositories.repositoryHooks
    this.repositoryIssueCommand = repositories.repositoryIssueCommand

    this.skillCommands = createRuntimeSkillCommands(deps)
    this.clientSettings = new RuntimeClientSettingsController(
      deps.host.store,
      () => deps.events.notifyReposChanged(),
      {
        artifacts: () => this.artifacts.hasService(),
        skills: () => this.skillCommands.hasSkillCloudService()
      },
      () => deps.window.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID
    )
    const { automation, automations } = createRuntimeAutomations(deps)
    this.automation = automation
    this.automations = automations
  }

  resolveRuntimeGitTarget(
    worktreeSelector: string
  ): ReturnType<RuntimeWorkspaceFileTargets['resolveGitTarget']> {
    return this.runtimeFileTargets.resolveGitTarget(worktreeSelector)
  }

  resolveRuntimeFileTarget(
    worktreeSelector: string
  ): ReturnType<RuntimeWorkspaceFileTargets['resolveFileTarget']> {
    return this.runtimeFileTargets.resolveFileTarget(worktreeSelector)
  }

  /** The worktree a Review with AI run uses, on this host. */
  async resolveAiReviewTarget(selector: string): Promise<AiReviewTarget> {
    const { host } = this.deps
    return aiReviewTargetFor(
      await this.resolveRuntimeGitTarget(selector),
      host.requireStore(),
      host.accounts.getCommitMessageAgentEnvironment()
    )
  }

  listHostPRCacheWorktrees(
    worktreeIds?: readonly string[],
    options?: { includeClosedUnlinked?: boolean }
  ): ReturnType<typeof listHostPRCacheWorktrees> {
    const { host, catalog } = this.deps
    return listHostPRCacheWorktrees(host.store, catalog.worktreeCatalog, worktreeIds, options)
  }

  loadLinearCommands(): Promise<RuntimeLinearCommands> {
    return this.linearCommandsLoader.load()
  }

  getUIState(): PersistedUIState {
    return this.clientUi.read()
  }

  updateUIState(updates: Partial<PersistedUIState>): PersistedUIState {
    return this.clientUi.update(updates)
  }

  recordFeatureInteraction(id: FeatureInteractionId): PersistedUIState {
    return this.clientUi.recordFeatureInteraction(id)
  }

  getCommittedTrustedOrcaHooks(): PersistedTrustedOrcaHooks {
    return this.clientUi.readCommittedHookTrust()
  }

  /** CI-line watches run on every host once it serves (`admit`), whether or not a chat was ever opened. */
  startPullRequestWatches(options: { admit?: boolean } = {}): void {
    const { host } = this.deps
    void import('../agent-session/lifecycle/pr-watch-workspace-sources').then(
      ({ startRuntimePullRequestWatches }) =>
        startRuntimePullRequestWatches(
          {
            legacySessionTabIds: host.inputs.legacyStructuredSessionTabIds,
            teammateHomeBots: () => host.store?.getBots?.() ?? [],
            resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
            store: () => host.requireStore()
          },
          options
        )
    )
  }
}
