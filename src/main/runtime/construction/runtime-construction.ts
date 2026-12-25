import { agentCliAutoUpdate } from './runtime-agent-cli-auto-update'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import * as teammate from '../../bots/team-share/teammate-view-caller'
import { collectLocalSavedStructuredAgentSessionIds } from '../agent-session/lifecycle/saved-structured-agent-session-restoration'
import type {
  RuntimeConstructionBindings as Bindings,
  RuntimeConstructionDependencies
} from './runtime-construction-dependencies'
import type { OrcaRuntimeWithRuntimeId as IdentityState } from './runtime-identity-state'
import type { OrcaRuntimeWithStopRequestedPtyIds as ServiceState } from './runtime-service-state'
import type { OrcaRuntimeWithPreservedBranchCleanup as HostServices } from './runtime-host-services'
import type { RuntimeEdgeCommandSurface } from './runtime-edge-command-controller'
import type { OrcaRuntimeWithListManagedWorktrees as ListManagedWorktrees } from '../workspaces/managed-workspace-operations'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/execution-host/project-execution-runtime'
import { OrcaRuntimeWithBotSessionHost } from '../orca-runtime-bot-session-host'
import type { RuntimeStore } from './runtime-store-contract'
import { installGitHubProjectAccounts } from '../../github/accounts/github-project-account'
import type { WorkspaceSleepPlatform } from '../workspaces/sleep/workspace-sleep-platform'
import type { StatsCollector } from '../../stats/collector'
import type { PrepareClaudeAuth } from '../../ipc/pty/host-env/types'
import type { RuntimeFileCommandSurface } from './runtime-file-command-surface'
import { installRuntimeFileCommandSurface } from './runtime-file-command-surface'
import type { RuntimeGitCommandSurface } from '../integrations/git/runtime-git-command-surface'
import { installRuntimeGitCommandSurface } from '../integrations/git/runtime-git-command-surface'
import type { RuntimeRepositoryCommandSurface } from '../repositories/runtime-repository-command-surface'
import { installRuntimeRepositoryCommandSurface } from '../repositories/runtime-repository-command-surface'
import type { RuntimeReviewCommandSurface } from './runtime-review-command-surface'
import { installRuntimeReviewCommandSurface } from './runtime-review-command-surface'
import type { RuntimeServiceCommandSurface } from './runtime-service-command-surface'
import { installRuntimeServiceCommandSurface } from './runtime-service-command-surface'
import { LazyRuntimeSkillCommands } from '../integrations/skill/lazy-runtime-skill-commands'
import type { RuntimeSkillCommandSurface } from '../integrations/skill/runtime-skill-command-contract'
import { installRuntimeSkillCommandSurface } from '../integrations/skill/runtime-skill-command-contract'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { RuntimeClientSettingsController } from '../client/settings/runtime-client-settings'
import { RuntimeSessionSearchSettingsController } from '../integrations/ai-vault/runtime-session-search-settings'
import type { AutomationChatSupport } from '../integrations/automations/runtime-automation-default-surface'
import * as Automations from '../integrations/automations/runtime-automation-command-surface'
import { LazyRuntimeOrchestrationFederation } from '../orchestration/federation/lazy-runtime-orchestration-federation'
import { configureRuntimeAiVaultSessionSources } from '../../ai-vault/discovery/ai-vault-session-sources-registry'
import { configureHostReadableTranscriptPathSources } from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import { createEphemeralAgentSessionClaimSigner } from '../agent-session/ownership/agent-session-claim-identity'
import { registerConptyDa1OverrideInstaller } from '../terminal/output/terminal-model-query-authority'
import { installRuntimeTerminalViewAttributes } from './runtime-terminal-view-attributes'
import { RuntimeMachineName } from '../hosts/platform-probe/runtime-machine-name'
import { setPRConflictSummaryRemoteFetches } from '../../github/pull-requests/conflicts/conflict-summary'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../../../shared/terminal/replay/terminal-scrollback-policy'

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- SAFETY: The constructor installs every checked canonical surface.
export abstract class OrcaRuntimeWithStateFields extends OrcaRuntimeWithBotSessionHost {
  abstract supportsAutomationChat(...args: Parameters<AutomationChatSupport>): Promise<boolean>
  declare protected readonly getLocalProviderFn: HostServices['getLocalProviderFn']
  declare readonly onPtyStopped: HostServices['onPtyStopped']
  declare protected readonly onTerminalAgentStatus: HostServices['onTerminalAgentStatus']
  declare protected readonly onTerminalProgramStatusFacet: HostServices['onTerminalProgramStatusFacet']
  declare protected readonly onTerminalSideEffects: HostServices['onTerminalSideEffects']
  declare protected readonly onClaudeTerminalEvidence: HostServices['onClaudeTerminalEvidence']
  declare readonly getAgentStatusSnapshotFn: HostServices['getAgentStatusSnapshotFn']
  declare protected readonly structuredAgentStatusSinkFn: HostServices['structuredAgentStatusSinkFn']
  declare readonly readObservedAgentStatusPaneIdentityFn: HostServices['readObservedAgentStatusPaneIdentityFn']
  declare protected readonly getAgentProviderSessionSnapshotFn: HostServices['getAgentProviderSessionSnapshotFn']
  declare protected readonly getAgentProviderSessionRowsForSessionFn: HostServices['getAgentProviderSessionRowsForSessionFn']
  declare protected readonly getAgentProviderSessionRowsForPaneFn: HostServices['getAgentProviderSessionRowsForPaneFn']
  declare protected readonly attestAgentHookCompatibilityAuthorityFn: HostServices['attestAgentHookCompatibilityAuthorityFn']
  declare protected readonly retireAgentHookCompatibilityAuthorityFn: HostServices['retireAgentHookCompatibilityAuthorityFn']
  declare protected readonly readHookCliWriterObservationFn:
    | Bindings['readHookCliWriterObservation']
    | null
  declare protected readonly checkHookAgentPresenceFn: HostServices['checkHookAgentPresenceFn']
  declare readonly subscribeAgentProviderSessionChangesFn:
    | Bindings['subscribeAgentProviderSessionChanges']
    | null
  declare protected readonly reconcileAgentStatusForEndedProcessFn: HostServices['reconcileAgentStatusForEndedProcessFn']
  declare protected readonly forgetHookAgentExitFn: HostServices['forgetHookAgentExitFn']
  declare protected readonly dropAgentStatusForRemovedWorktreeFn: HostServices['dropAgentStatusForRemovedWorktreeFn']
  declare protected readonly canRecoverPersistentLocalPtysFn: HostServices['canRecoverPersistentLocalPtysFn']
  declare protected readonly getPairedDeviceNameFn: HostServices['getPairedDeviceNameFn']
  declare protected readonly getPairedDeviceAccountFn: Bindings['getPairedDeviceAccount']
  declare protected readonly buildAgentHookPtyEnv: HostServices['buildAgentHookPtyEnv']
  declare protected readonly getDesktopWindowStatusFn: HostServices['getDesktopWindowStatusFn']
  protected readonly headlessTerminalScrollbackRows: number
  declare protected readonly prepareAiVaultSessionResumeFn: HostServices['prepareAiVaultSessionResumeFn']
  declare protected readonly prepareCodexStructuredLaunchFn: HostServices['prepareCodexStructuredLaunchFn']
  declare protected readonly resolveCodexStructuredLaunchHomeFn: HostServices['resolveCodexStructuredLaunchHomeFn']
  declare protected readonly prepareCodexCatalogProbeHomeFn: HostServices['prepareCodexCatalogProbeHomeFn']
  declare protected readonly agentSessionClaimSigner: HostServices['agentSessionClaimSigner']
  readonly agentCliAutoUpdate = agentCliAutoUpdate
  declare protected readonly store: IdentityState['store']
  declare protected readonly clientSettings: IdentityState['clientSettings']
  declare protected readonly automation: IdentityState['automation']
  declare protected readonly orchestrationEnvironmentTransport: IdentityState['orchestrationEnvironmentTransport']
  declare protected readonly orchestrationFederation: IdentityState['orchestrationFederation']
  declare protected readonly skillCommands: ServiceState['skillCommands']

  abstract showManagedWorktree(
    ...args: Parameters<ListManagedWorktrees['showManagedWorktree']>
  ): ReturnType<ListManagedWorktrees['showManagedWorktree']>
  abstract resolveProjectRuntimeForWorktree(
    worktreeId: string | null | undefined
  ): ProjectExecutionRuntimeResolution | undefined

  readonly getSetupTerminalTitle: () => string

  protected readonly prepareClaudeAuth?: PrepareClaudeAuth

  readonly workspaceSleepPlatform: WorkspaceSleepPlatform | null

  declare protected readonly getAgentStatusSnapshotForPaneFn: HostServices['getAgentStatusSnapshotForPaneFn']

  protected readonly publicPaneStatusFn?: Bindings['getPublicAgentStatusSnapshotForPane']

  /** The agent's full final reply for that finished lead turn; status rows carry only a capped preview. */
  readonly getAcceptedAgentReply: Bindings['getAcceptedAgentReply']
  /** Synchronous on every hook status row change, including clears. */
  readonly subscribeAgentStatusRowChanges: Bindings['subscribeAgentStatusRowChanges']

  protected readonly machineName = new RuntimeMachineName(
    () => this.store?.getSettings?.().machineName
  )

  constructor(
    store: RuntimeStore | null = null,
    stats?: StatsCollector,
    deps?: RuntimeConstructionDependencies
  ) {
    super()
    this.store = store
    installGitHubProjectAccounts(store, () => this.resolvedWorktrees.peek()?.worktrees ?? [])
    this.legacyStructuredSessionTabIds =
      deps?.legacyStructuredSessionTabIds ?? collectLocalSavedStructuredAgentSessionIds(store)
    this.machineName.start()
    this.getSetupTerminalTitle = deps?.getSetupTerminalTitle ?? (() => 'Setup')
    this.prepareClaudeAuth = deps?.prepareClaudeAuth
    installRuntimeFileCommandSurface(
      this,
      this.fileSearch,
      this.terminalArtifacts,
      this.fileAccess,
      this.fileReads,
      this.fileMutations,
      this.stagedFileSaveCommands,
      this.fileWatches,
      this.terminalPaths
    )
    // Host start: drop what a crashed run's staged saves left in the staging folder.
    this.stagedFileSaveCommands.sweepOrphans()
    installRuntimeGitCommandSurface(this, this.gitCommands)
    installRuntimeRepositoryCommandSurface(this, {
      projectHostSetups: this.projectHostSetups,
      projectGroups: this.projectGroups,
      nestedRepoImport: this.nestedRepoImport,
      serverEnvironment: this.serverEnvironment,
      repositorySparsePresets: this.repositorySparsePresets,
      repositoryRegistrations: this.repositoryRegistrations,
      repositoryClones: this.repositoryClones,
      repositorySettings: this.repositorySettings,
      repositoryRefQueries: this.repositoryRefQueries,
      hostedReviews: this.hostedReviews,
      gitHubRepositoryQueries: this.gitHubRepositoryQueries,
      repositoryHooks: this.repositoryHooks,
      repositoryIssueCommand: this.repositoryIssueCommand
    })
    installRuntimeReviewCommandSurface(this, {
      gitLabQueries: this.gitLabQueryCommands,
      gitLabMutations: this.gitLabMutationCommands,
      gitHubReviewQueries: this.gitHubReviewQueries,
      gitHubReviewMutations: this.gitHubReviewMutations,
      gitHubIssueComments: this.gitHubIssueComments,
      gitHubProjects: this.gitHubProjectCommands
    })
    installRuntimeServiceCommandSurface(this, {
      aiVault: this.aiVault,
      sessionSearchSettings: new RuntimeSessionSearchSettingsController(
        store,
        deps?.applySessionSearchSettings ?? null
      ),
      clientEvents: this.clientEvents,
      nativeChatDraftResolutions: this.nativeChatDraftResolutions,
      subscriptions: this.subscriptions,
      mobileNotifications: this.mobileNotifications,
      accounts: this.accounts,
      mobileSpeechOwners: this.mobileSpeechOwners,
      browserDrivers: this.browserDrivers,
      messageWaiters: this.messageWaiters
    })
    this.skillCommands = new LazyRuntimeSkillCommands({
      getRuntimeId: () => this.runtimeId,
      getUserDataPath: () => getAppEnvironment().getPath('userData'),
      isPackaged: () => getAppEnvironment().isPackaged(),
      getSettings: () => this.store?.getSettings?.() ?? {},
      listRepos: () => this.listRepos(),
      listFolderWorkspaces: () =>
        (this.store?.getFolderWorkspaces?.() ?? []).map((workspace) => ({
          id: workspace.id,
          folderPath: workspace.folderPath,
          connectionId: workspace.connectionId,
          executionHostId: workspace.executionHostId
        })),
      listResolvedWorktrees: () => this.listResolvedWorktrees(),
      showManagedWorktree: (selector) => this.showManagedWorktree(selector),
      resolveProjectRuntimeForWorktree: (worktreeId) =>
        this.resolveProjectRuntimeForWorktree(worktreeId),
      getClaudeConfigDirectory: (target) => this.accounts.getClaudeConfigDirectory(target),
      skillTransactionRecovery: (deps?.skillTransactionRecovery ?? Promise.resolve()).catch(
        (error) => {
          console.warn('[skills] startup transaction recovery failed:', error)
        }
      )
    })
    installRuntimeSkillCommandSurface(this, this.skillCommands)
    Object.assign(this, this.edgeCommands.surface)
    this.clientSettings = new RuntimeClientSettingsController(
      store,
      () => this.notifyReposChanged(),
      {
        artifacts: () => this.artifacts.hasService(),
        skills: () => this.skillCommands.hasSkillCloudService()
      },
      () => this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID
    )
    this.automation = Automations.installRuntimeAutomations(this, store)
    this.wireSessionTabLists(store?.getMobileClientTabSelections?.())
    this.orchestrationEnvironmentTransport = deps?.orchestrationEnvironmentTransport ?? null
    this.workspaceSleepPlatform = deps?.workspaceSleepPlatform ?? null
    this.orchestrationFederation = new LazyRuntimeOrchestrationFederation(
      this,
      this.orchestrationEnvironmentTransport
    )
    if (stats) {
      this.stats = stats
    }
    this.getAgentStatusSnapshotFn = deps?.getAgentStatusSnapshot ?? null
    this.getAgentStatusSnapshotForPaneFn = deps?.getAgentStatusSnapshotForPane ?? null
    this.publicPaneStatusFn = deps?.getPublicAgentStatusSnapshotForPane
    this.structuredAgentStatusSinkFn = deps?.structuredAgentStatusSink ?? null
    this.readObservedAgentStatusPaneIdentityFn =
      deps?.readObservedAgentStatusPaneIdentity ?? (() => ({ kind: 'unobserved' }))
    this.getAgentProviderSessionSnapshotFn =
      deps?.getAgentProviderSessionSnapshot ?? deps?.getAgentStatusSnapshot ?? null
    this.getAgentProviderSessionRowsForSessionFn =
      deps?.getAgentProviderSessionRowsForSession ?? null
    this.getPaneAgentIdentityFn = deps?.getPaneAgentIdentity ?? null
    this.getAgentProviderSessionRowsForPaneFn = deps?.getAgentProviderSessionRowsForPane ?? null
    this.getAcceptedAgentReply = deps?.getAcceptedAgentReply ?? (() => undefined)
    this.subscribeAgentStatusRowChanges = deps?.subscribeAgentStatusRowChanges ?? (() => () => {})
    this.subscribeAgentStatusRowChanges(() => this.agentProjections.orchestrationReply.invalidate())
    this.attestAgentHookCompatibilityAuthorityFn =
      deps?.attestAgentHookCompatibilityAuthority ?? null
    this.retireAgentHookCompatibilityAuthorityFn =
      deps?.retireAgentHookCompatibilityAuthority ?? null
    this.retireUserClosedPaneResumeFn = deps?.retireUserClosedPaneResume ?? null
    this.readHookCliWriterObservationFn = deps?.readHookCliWriterObservation ?? null
    this.checkHookAgentPresenceFn = deps?.checkHookAgentPresence ?? null
    this.subscribeAgentProviderSessionChangesFn = deps?.subscribeAgentProviderSessionChanges ?? null
    this.reconcileAgentStatusForEndedProcessFn = deps?.reconcileAgentStatusForEndedProcess ?? null
    this.forgetHookAgentExitFn = deps?.forgetHookAgentExit ?? null
    this.dropAgentStatusForRemovedWorktreeFn = deps?.dropAgentStatusForRemovedWorktree ?? null
    this.canRecoverPersistentLocalPtysFn = deps?.canRecoverPersistentLocalPtys ?? (() => true)
    const pairedDeviceName = deps?.getPairedDeviceName ?? (() => null)
    // The owner's view of a teammate's workspace is a device on this computer, named as it is.
    this.getPairedDeviceNameFn = (pairedDeviceId) =>
      teammate.isTeammateViewDevice(pairedDeviceId) && !teammate.viewerDeviceOfView(pairedDeviceId)
        ? this.machineName.read()
        : pairedDeviceName(pairedDeviceId)
    this.getPairedDeviceAccountFn = deps?.getPairedDeviceAccount ?? (() => null)
    // Headless serve skips registerCoreHandlers but still needs managed-Codex/WSL/folder AiVault sources.
    configureRuntimeAiVaultSessionSources(store, deps?.getAdditionalAiVaultCodexHomePaths)
    if (deps?.getAdditionalAiVaultCodexHomePaths) {
      configureHostReadableTranscriptPathSources({
        getAdditionalCodexHomePaths: deps.getAdditionalAiVaultCodexHomePaths
      })
    }
    // Resolve lazily: attachMainWindowServices replaces the initial provider with the daemon adapter later.
    this.getLocalProviderFn = deps?.getLocalProvider ?? null
    this.onPtyStopped = deps?.onPtyStopped ?? null
    this.onTerminalAgentStatus = deps?.onTerminalAgentStatus ?? null
    this.onTerminalProgramStatusFacet = deps?.onTerminalProgramStatusFacet ?? null
    this.onClaudeTerminalEvidence = deps?.onClaudeTerminalEvidence ?? null
    this.buildAgentHookPtyEnv = deps?.buildAgentHookPtyEnv ?? null
    this.getDesktopWindowStatusFn = deps?.getDesktopWindowStatus ?? (() => 'openable')
    this.headlessTerminalScrollbackRows =
      deps?.headlessTerminalScrollbackRows ?? DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT
    this.prepareAiVaultSessionResumeFn = deps?.prepareAiVaultSessionResume ?? null
    this.prepareCodexStructuredLaunchFn = deps?.prepareCodexStructuredLaunch ?? null
    this.resolveCodexStructuredLaunchHomeFn = deps?.resolveCodexStructuredLaunchHome ?? null
    this.prepareCodexCatalogProbeHomeFn = deps?.prepareCodexCatalogProbeHome ?? null
    this.agentSessionClaimSigner =
      deps?.agentSessionClaimSigner ?? createEphemeralAgentSessionClaimSigner(this.runtimeId)
    this.onTerminalSideEffects = deps?.onTerminalSideEffects ?? null
    // ConPTY spawn marks can follow emulator creation; retrofit DA1.
    registerConptyDa1OverrideInstaller((ptyId) =>
      this.headlessModels.ensureNativeWindowsConptyDa1Override(ptyId)
    )
    // Apply renderer changes to live emulators too: cursor query parity and per-PTY OSC color reset.
    installRuntimeTerminalViewAttributes(() => this.headlessTerminals.values())

    // Conflict previews and create refreshes must queue through one fetch owner.
    setPRConflictSummaryRemoteFetches(this.remoteFetches)
  }
}

// oxlint-disable-next-line typescript/consistent-type-definitions, typescript/no-unsafe-declaration-merging -- SAFETY: This merge models the constructor-installed canonical methods.
export interface OrcaRuntimeWithStateFields
  extends
    RuntimeFileCommandSurface,
    RuntimeGitCommandSurface,
    RuntimeRepositoryCommandSurface,
    RuntimeReviewCommandSurface,
    RuntimeServiceCommandSurface,
    RuntimeSkillCommandSurface,
    Automations.RuntimeAutomationCommandSurface,
    RuntimeEdgeCommandSurface {}
