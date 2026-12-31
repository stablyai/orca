import { fetchMissingCreateBase } from '../../../workspaces/creation/missing-create-base-fetch'
import { withLineageProvenance } from '../lineage/runtime-worktree-lineage-resolution'
import { RuntimeLineageError, LINEAGE_PARENT_AMBIGUOUS } from '../lineage/runtime-lineage-error'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { ExecutionHostNotDispatchableError } from '../../../providers/execution-host-provider-dispatch'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import type { PreparationRearmHolder } from '../../../workspaces/creation/preparation/worktree-create-preparation'
import { invalidateAuthorizedRootsCacheForRepo } from '../../../workspaces/authorized-roots/registered-worktree-roots-scoped-invalidation'
import type { RuntimeWorkspaceCreateEvents } from '../../../workspaces/creation/workspace-create-telemetry'
import { assertWslMoveRepoWritable } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { assertWorkspaceCreateNotInOfflineWsl } from '../../../wsl/host-lifecycle/wsl-offline-project-admission'
import type { WorkspaceCreationHandle } from '../lifecycle/workspace-lifecycle-creations'
import { workspaceLifecycleKey } from '../lifecycle/workspace-lifecycle-commands'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { withProjectWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'
import { extendOrcaWorktreeSettle } from '../../../workspaces/catalog/orca-worktree-mutation-echo'
import { createdWorktreeLifecycleIdentity } from '../lifecycle/worktree-lifecycle-event'

import { refuseWindowsOnlyCreateAgent } from './worktree-create-agent-refusal'
import type { ManagedWorktreeCreationHost } from './managed-worktree-creation-host'
import type { WorktreeStartupPlans } from '../startup/worktree-startup-plans'
import type { CreatedWorktreeTerminals } from '../startup/created-worktree-terminals'
import type { RuntimeWorkspaceNavigation } from '../startup/runtime-workspace-navigation'
import type { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'

/** Creates a workspace in a project: its checkout or folder, its setup and its first terminals. */
export class ManagedWorktreeCreation {
  constructor(
    private readonly host: ManagedWorktreeCreationHost,
    private readonly startupPlans: WorktreeStartupPlans,
    private readonly terminals: CreatedWorktreeTerminals,
    private readonly navigation: RuntimeWorkspaceNavigation,
    private readonly remoteFetches: RuntimeRemoteFetchController
  ) {}

  async create(args: RuntimeManagedWorktreeCreateArgs): Promise<CreateWorktreeResult> {
    // Re-arm a consumed checkout after terminal startup, including failed creates.
    const rearm: PreparationRearmHolder = { fire: () => {} }
    try {
      const { trackRuntimeWorkspaceCreate } =
        await import('../../../workspaces/creation/workspace-create-telemetry')
      return await trackRuntimeWorkspaceCreate(args, (events) =>
        this.performCreate(args, rearm, events)
      )
    } finally {
      rearm.fire()
    }
  }

  private async performCreate(
    args: RuntimeManagedWorktreeCreateArgs,
    rearm: PreparationRearmHolder,
    events: RuntimeWorkspaceCreateEvents
  ): Promise<CreateWorktreeResult> {
    const store = this.host.requireStore()

    const { assertOpenCodeModelLaunchPreferencesAbsent } =
      await import('../../../opencode/model-launch/opencode-model-startup-plan')
    assertOpenCodeModelLaunchPreferencesAbsent(
      args.startup ? (args.startupAgent ?? args.createdWithAgent) : undefined,
      args.startupSessionOptions ?? args.startupLaunchPreferences
    )

    const repo = await this.host.resolveRepo(args.repoSelector)
    // Before the plugin hook, the first thing a create runs.
    assertWslMoveRepoWritable(store, repo)
    assertWorkspaceCreateNotInOfflineWsl(repo, store.getSettings())
    return withProjectWorktreeCreate(repo, async () => {
      const { applyWorkspaceCreatePluginHook } =
        await import('../../../plugins/hooks/workspace-create-plugin-hook')
      const request = await applyWorkspaceCreatePluginHook(args, repo)
      // Listed from here: a create refused before its project resolved has nothing to show.
      const creation = this.host.getLifecycle()?.openCreate({
        creationId: request.creationId,
        repoId: repo.id,
        keyOf: (worktreeId) => workspaceLifecycleKey(getRepoExecutionHostId(repo), worktreeId)
      })
      return this.createInResolvedProject(request, repo, creation, rearm, events).finally(() =>
        creation?.close()
      )
    })
  }

  private createStartupBuilders(
    repo: Repo,
    options: {
      worktreePath?: string
      startupCwd?: string
      skipOpenCodeModelPreflight?: boolean
    }
  ) {
    return {
      agent: (
        agent: Parameters<WorktreeStartupPlans['forAgent']>[1],
        prompt: Parameters<WorktreeStartupPlans['forAgent']>[2],
        preferences: Parameters<WorktreeStartupPlans['forAgent']>[3],
        inputs: Parameters<WorktreeStartupPlans['forAgent']>[4]
      ) => this.startupPlans.forAgent(repo, agent, prompt, preferences, { ...inputs, ...options }),
      draft: (
        draft: Parameters<WorktreeStartupPlans['forDraft']>[1],
        requestedAgent: Parameters<WorktreeStartupPlans['forDraft']>[2],
        launchSource: Parameters<WorktreeStartupPlans['forDraft']>[3],
        inputs: Parameters<WorktreeStartupPlans['forDraft']>[4]
      ) =>
        this.startupPlans.forDraft(repo, draft, requestedAgent, launchSource, {
          ...inputs,
          ...options
        })
    }
  }

  private async planInitialStartup(
    args: RuntimeManagedWorktreeCreateArgs,
    repo: Repo,
    createSettings: ReturnType<
      ReturnType<ManagedWorktreeCreationHost['requireStore']>['getSettings']
    >
  ) {
    const { resolveManagedWorktreeCreateStartup, shouldDeferManagedWorktreeStartupForFolderRules } =
      await import('../startup/managed-worktree-create-startup')
    const folderRepo = isFolderRepo(repo)
    // Defer final planning only when host folder rules exist so single-plan creates skip duplicate preflight.
    const needsWorktreePathStartup = shouldDeferManagedWorktreeStartupForFolderRules({
      isFolderRepo: folderRepo,
      hasPrebuiltStartup: Boolean(args.startup),
      hasStartupTarget: Boolean(args.startupAgent || args.startupDraft),
      agentPermissionFolders: createSettings.agentPermissionFolders
    })
    const earlyStartupArgs = needsWorktreePathStartup
      ? { ...args, onStartupPromptCarry: undefined }
      : args
    const planned = resolveManagedWorktreeCreateStartup(
      earlyStartupArgs,
      createSettings,
      this.createStartupBuilders(repo, {
        ...(folderRepo ? { worktreePath: repo.path, startupCwd: args.startupCwd } : {}),
        ...(needsWorktreePathStartup ? { skipOpenCodeModelPreflight: true } : {})
      })
    )
    const startup = await refuseWindowsOnlyCreateAgent(planned, args, repo, createSettings)
    return { startup, needsWorktreePathStartup }
  }

  private async createInResolvedProject(
    args: RuntimeManagedWorktreeCreateArgs,
    repo: Repo,
    creation: WorkspaceCreationHandle | undefined,
    rearm: PreparationRearmHolder,
    events: RuntimeWorkspaceCreateEvents
  ): Promise<CreateWorktreeResult> {
    const store = this.host.requireStore()
    const onWorkspaceCreated = (worktreeId: string): void => {
      creation?.named(worktreeId)
      args.onWorkspaceCreated?.(worktreeId)
    }
    assertWslMoveRepoWritable(store, repo)
    const createSettings = store.getSettings()
    const [
      { resolveDeferredManagedWorktreeStartup },
      { createdWorkspaceActivationCallbacks },
      { resolveWorktreeCreateRoute }
    ] = await Promise.all([
      import('../startup/managed-worktree-create-startup'),
      import('../startup/workspace-create-activation'),
      import('../../../workspaces/creation/worktree-create-execution-host-route')
    ])
    const { startup, needsWorktreePathStartup } = await this.planInitialStartup(
      args,
      repo,
      createSettings
    )
    const activationCallbacks = createdWorkspaceActivationCallbacks(
      this.navigation.activate.bind(this.navigation),
      args.navigation,
      {
        hostId: getRepoExecutionHostId(repo),
        ...(args.creatorWindowKey ? { creatorWindowKey: args.creatorWindowKey } : {})
      }
    )
    const lineageInput =
      args.lineage || args.comment ? { ...args.lineage, comment: args.comment } : undefined
    // Match IPC routing: executionHostId-only SSH repos must not create locally.
    const createRoute = resolveWorktreeCreateRoute(repo)
    if (isFolderRepo(repo)) {
      const folderLineage =
        !args.botOwner || (!args.orchestrationProvenance && lineageInput?.orchestrationContext)
          ? await this.host.lineage.resolve(lineageInput, repo).catch(() => undefined)
          : undefined
      events.begin(repo.path, { isFolder: true })
      // A folder workspace is a registration, not a filesystem create, so it is host-agnostic.
      return (await import('./runtime-folder-worktree-create')).createRuntimeFolderWorktree({
        request: withLineageProvenance(args, folderLineage),
        repo,
        startup: startup.effectiveStartup,
        startupFollowup: startup.effectiveStartupFollowup,
        startupLaunchRuntime: startup.startupLaunchRuntime,
        startupAppliedAgentArgs: startup.effectiveAppliedAgentArgs,
        startupAppliedExtraAgentArgs: startup.effectiveAppliedExtraAgentArgs,
        createdWithAgent: startup.effectiveCreatedWithAgent,
        promisedAgentChat: args.promisedAgentChat,
        onWorkspaceCreated,
        draftPaste: startup.effectiveDraftPaste,
        deps: {
          store,
          terminals: this.terminals.portsFor(args, activationCallbacks.local),
          invalidateResolvedWorktrees: () => this.host.changes.invalidateWorktrees(),
          notifyWorktreesChanged: (repoId) => this.host.changes.notifyWorktrees(repoId),
          emitCreated: (event) => this.host.changes.emitLifecycle(event),
          activate: activationCallbacks.folder,
          setup: {
            runtimeTarget: () => this.host.gitOptions.local(repo),
            gitBashProbe: startup.gitBashProbe,
            shouldUseSetupRunner:
              this.host.canShowSetupTerminal() || Boolean(startup.effectiveStartup)
          }
        }
      })
    }
    const lineageResolution = await this.host.lineage
      .resolve(lineageInput, repo)
      .catch(async (error: unknown) => {
        if (error instanceof RuntimeLineageError && error.code === LINEAGE_PARENT_AMBIGUOUS) {
          const { formatAmbiguousCwdParentMessage } =
            await import('../lineage/runtime-worktree-lineage-resolution')
          throw new RuntimeLineageError(
            error.code,
            formatAmbiguousCwdParentMessage(args.startupAgent ?? args.createdWithAgent)
          )
        }
        throw error
      })
    const stampedArgs = withLineageProvenance(args, lineageResolution)
    if (createRoute.kind === 'runtime') {
      throw new ExecutionHostNotDispatchableError(createRoute.hostId)
    }
    const timing = events.begin(repo.path)
    if (createRoute.kind === 'ssh') {
      // Tagged before the refusal so the failed-create event keeps naming its host.
      timing.recordExecutionHost('ssh')
      throw new SshHostNotServedError(createRoute.connectionId)
    }
    const [
      { createRuntimeLocalManagedWorktree },
      { buildRuntimeSetupReceipt, prepareRuntimeLocalWorktreeSetup },
      { notifyLineageRepos },
      { startRuntimeLocalWorktreeTerminals }
    ] = await Promise.all([
      import('./runtime-local-worktree-create'),
      import('./runtime-local-worktree-setup'),
      import('../../../workspaces/catalog/worktree-lineage-change-notification'),
      import('../startup/runtime-local-worktree-terminal-startup')
    ])
    const localCreate = await createRuntimeLocalManagedWorktree({
      request: stampedArgs,
      repo,
      store: this.host.requireStore(),
      createdWithAgent: startup.effectiveCreatedWithAgent,
      hostedReviewExecutionContext: this.host.gitOptions.hostedReview(repo),
      resolveRemoteTrackingBase: (path, base, ...options) =>
        this.remoteFetches.resolveRemoteTrackingBase(path, base, ...options),
      hasRemoteTrackingRef: (path, base, ...options) =>
        this.remoteFetches.hasRemoteTrackingRef(path, base, ...options),
      getOrStartRemoteTrackingBaseRefresh: (path, base, ...options) =>
        this.remoteFetches.getOrStartRemoteTrackingBaseRefresh(path, base, ...options),
      fetchMissingBase: (base, options) =>
        fetchMissingCreateBase(repo, base, this.remoteFetches, options),
      onWorktreeMetadataPersisted: (persistedWorktree) => {
        onWorkspaceCreated(persistedWorktree.id)
        return this.host.lineage.record(persistedWorktree, lineageResolution)
      },
      rearm,
      timing
    })
    const { worktree, worktreePath, created, addResult, metadataResult } = localCreate
    const { lineage, workspaceLineage } = metadataResult
    const deferredStartup = needsWorktreePathStartup
      ? await resolveDeferredManagedWorktreeStartup({
          args,
          initialStartup: startup,
          latestSettings: store.getSettings(),
          build: this.createStartupBuilders(repo, { worktreePath, startupCwd: args.startupCwd })
        })
      : { startup }
    const finalStartup = deferredStartup.startup
    const repoHostId = getRepoExecutionHostId(repo)
    // Register the fresh row (and any new instanceId) with window ownership before terminals bind or activate.
    await this.host.noteWorkspaceCreated(
      worktree.hostId === repoHostId ? worktree : { ...worktree, hostId: repoHostId }
    )

    const preparedSetup = await prepareRuntimeLocalWorktreeSetup({
      request: args,
      repo,
      worktreePath,
      settings: createSettings,
      store,
      runtimeTarget: this.host.gitOptions.local(repo),
      gitBashProbe: finalStartup.gitBashProbe,
      shouldUseSetupRunner:
        this.host.canShowSetupTerminal() || Boolean(finalStartup.effectiveStartup),
      warning:
        [
          localCreate.staleBaseWarning,
          localCreate.includeCopyWarning,
          addResult.upstreamWarning,
          deferredStartup.warning
        ]
          .filter(Boolean)
          .join(' ') || undefined
    })
    const { setup, defaultTabs, setupTrustMismatch } = preparedSetup

    this.host.changes.invalidateWorktrees()
    this.host.changes.invalidateScan(repo.id)
    // Invalidate this repo's authorized-root cache so CLI creates work; global invalidation needlessly rescans every repo.
    invalidateAuthorizedRootsCacheForRepo(store, repo)

    extendOrcaWorktreeSettle(repo.id)
    notifyLineageRepos(
      (id: string) => this.host.changes.notifyWorktrees(id),
      repo.id,
      lineage?.parentWorktreeId
    )
    const terminalResult = await startRuntimeLocalWorktreeTerminals({
      request: args,
      repo,
      worktree,
      setup,
      defaultTabs,
      startup: finalStartup.effectiveStartup,
      startupFollowup: finalStartup.effectiveStartupFollowup,
      startupLaunchRuntime: finalStartup.startupLaunchRuntime,
      startupAppliedAgentArgs: finalStartup.effectiveAppliedAgentArgs,
      startupAppliedExtraAgentArgs: finalStartup.effectiveAppliedExtraAgentArgs,
      createdWithAgent: finalStartup.effectiveCreatedWithAgent,
      promisedAgentChat: args.promisedAgentChat,
      draftPaste: finalStartup.effectiveDraftPaste,
      warning: preparedSetup.warning,
      ports: this.terminals.portsFor(args, activationCallbacks.local, worktree)
    })
    this.host.changes.emitLifecycle({
      kind: 'created',
      worktreeId: worktree.id,
      path: worktree.path,
      branch: worktree.branch,
      ...createdWorktreeLifecycleIdentity(worktree)
    })
    // Last, because a phone cuts a long text at its end.
    const warning = [terminalResult.warning, localCreate.companionSetupWarning]
      .filter(Boolean)
      .join(' ')
    return {
      worktree: {
        ...worktree,
        parentWorktreeId: lineage?.parentWorktreeId ?? null,
        childWorktreeIds: [],
        lineage,
        workspaceLineage,
        git: created
      },
      ...(lineageInput ? metadataResult : {}),
      ...(terminalResult.returnedSetup ? { setup: terminalResult.returnedSetup } : {}),
      ...(args.awaitTerminalProvisioning
        ? {
            setupReceipt: buildRuntimeSetupReceipt(
              preparedSetup,
              terminalResult.didSpawnSetup,
              terminalResult.setupTerminalHandle
            )
          }
        : {}),
      ...(defaultTabs ? { defaultTabs } : {}),
      ...(setupTrustMismatch ? { setupTrustMismatch } : {}),
      ...(warning ? { warning } : {}),
      ...(localCreate.staleBase ? { staleBase: localCreate.staleBase } : {}),
      ...(localCreate.baseFallback ? { baseFallback: localCreate.baseFallback } : {}),
      ...(addResult.localBaseRefRefresh
        ? { localBaseRefRefresh: addResult.localBaseRefRefresh }
        : {}),
      ...(addResult.localBaseRefUpdateSuggestion
        ? { localBaseRefUpdateSuggestion: addResult.localBaseRefUpdateSuggestion }
        : {}),
      ...(terminalResult.didSpawnStartup && terminalResult.startupTerminalHandle
        ? {
            startupTerminal: {
              spawned: true,
              handle: terminalResult.startupTerminalHandle,
              ...(terminalResult.startupTerminalTabId
                ? { tabId: terminalResult.startupTerminalTabId }
                : {}),
              ...(terminalResult.startupTerminalPaneKey
                ? { paneKey: terminalResult.startupTerminalPaneKey }
                : {}),
              ...(terminalResult.startupTerminalPtyId
                ? { ptyId: terminalResult.startupTerminalPtyId }
                : {}),
              surface: 'background' as const
            }
          }
        : {})
    }
  }
}
