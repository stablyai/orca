import { fetchMissingCreateBase } from '../../../workspaces/creation/missing-create-base-fetch'
import { traceCreate, traceCreateGroup } from '../../../observability/runtime-worktree-create-trace'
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

  create(args: RuntimeManagedWorktreeCreateArgs): Promise<CreateWorktreeResult> {
    return traceCreateGroup('managed', () => this.createManaged(args))
  }

  private async createManaged(
    args: RuntimeManagedWorktreeCreateArgs
  ): Promise<CreateWorktreeResult> {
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

    const repo = await traceCreate('resolve_repo', () => this.host.resolveRepo(args.repoSelector))
    // Before the plugin hook, the first thing a create runs.
    assertWslMoveRepoWritable(store, repo)
    assertWorkspaceCreateNotInOfflineWsl(repo, store.getSettings())
    return withProjectWorktreeCreate(repo, async () => {
      const request = await traceCreate('plugin_hook', async () => {
        const { applyWorkspaceCreatePluginHook } =
          await import('../../../plugins/hooks/workspace-create-plugin-hook')
        return applyWorkspaceCreatePluginHook(args, repo)
      })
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
      { resolveManagedWorktreeCreateStartup },
      { createdWorkspaceActivationCallbacks },
      { resolveWorktreeCreateRoute }
    ] = await traceCreate('load_startup', () =>
      Promise.all([
        import('../startup/managed-worktree-create-startup'),
        import('../startup/workspace-create-activation'),
        import('../../../workspaces/creation/worktree-create-execution-host-route')
      ])
    )
    const startup = await traceCreate('resolve_startup', () => {
      const planned = resolveManagedWorktreeCreateStartup(args, createSettings, {
        agent: (...inputs) => this.startupPlans.forAgent(repo, ...inputs),
        draft: (...inputs) => this.startupPlans.forDraft(repo, ...inputs)
      })
      return refuseWindowsOnlyCreateAgent(planned, args, repo, createSettings)
    })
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
    const resolveParent = () =>
      traceCreate('resolve_parent', () => this.host.lineage.resolve(lineageInput, repo))
    if (isFolderRepo(repo)) {
      const folderLineage =
        !args.botOwner || (!args.orchestrationProvenance && lineageInput?.orchestrationContext)
          ? await resolveParent().catch(() => undefined)
          : undefined
      events.begin(repo.path, { isFolder: true })
      // A folder workspace is a registration, not a filesystem create, so it is host-agnostic.
      return (await import('./runtime-folder-worktree-create')).createRuntimeFolderWorktree({
        request: withLineageProvenance(args, folderLineage),
        repo,
        startup: startup.effectiveStartup,
        startupFollowup: startup.effectiveStartupFollowup,
        startupLaunchRuntime: startup.startupLaunchRuntime,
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
    const lineageResolution = await resolveParent().catch(async (error: unknown) => {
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
      { observeSetupForCallersAgent, startRuntimeLocalWorktreeTerminals }
    ] = await traceCreate('load_checkout', () =>
      Promise.all([
        import('./runtime-local-worktree-create'),
        import('./runtime-local-worktree-setup'),
        import('../../../workspaces/catalog/worktree-lineage-change-notification'),
        import('../startup/runtime-local-worktree-terminal-startup')
      ])
    )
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
    const repoHostId = getRepoExecutionHostId(repo)
    // Register the fresh row (and any new instanceId) with window ownership before terminals bind or activate.
    await this.host.noteWorkspaceCreated(
      worktree.hostId === repoHostId ? worktree : { ...worktree, hostId: repoHostId }
    )

    const preparedSetup = await traceCreate('prepare_setup', prepareRuntimeLocalWorktreeSetup, {
      request: args,
      repo,
      worktreePath,
      settings: createSettings,
      store,
      runtimeTarget: this.host.gitOptions.local(repo),
      gitBashProbe: startup.gitBashProbe,
      shouldUseSetupRunner: this.host.canShowSetupTerminal() || Boolean(startup.effectiveStartup),
      warning:
        [localCreate.staleBaseWarning, localCreate.includeCopyWarning, addResult.upstreamWarning]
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
    const request = observeSetupForCallersAgent(args, {
      setup,
      startup: startup.effectiveStartup,
      createdWithAgent: startup.effectiveCreatedWithAgent
    })
    const terminalResult = await traceCreate('terminals', startRuntimeLocalWorktreeTerminals, {
      request,
      repo,
      worktree,
      setup,
      defaultTabs,
      startup: startup.effectiveStartup,
      startupFollowup: startup.effectiveStartupFollowup,
      startupLaunchRuntime: startup.startupLaunchRuntime,
      createdWithAgent: startup.effectiveCreatedWithAgent,
      promisedAgentChat: args.promisedAgentChat,
      draftPaste: startup.effectiveDraftPaste,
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
      ...(request.awaitTerminalProvisioning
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
