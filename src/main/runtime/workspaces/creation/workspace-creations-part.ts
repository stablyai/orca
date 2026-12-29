import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import { type WorkspaceIdentity, workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { CreateWorktreeResult } from '#shared/worktree/create-types'
import type { Worktree } from '#shared/worktree/types'
import { readUnattendedSetupTrustContext } from '../../../workspace-hooks/effective-hook-config'
import {
  prunePendingWorktreesForItemGone,
  prunePendingWorktreesFromScan
} from '../../window-ownership/runtime-window-ownership-bot-catalog'
import { CreatedWorktreeTerminals } from '../startup/created-worktree-terminals'
import {
  provisionWorktreeTerminals,
  type WorktreeTerminalProvisioningHost
} from '../startup/runtime-worktree-terminal-provisioning'
import { RuntimeSetupTabAutoClose } from '../startup/setup-tab-auto-close-runtime'
import { GroupFolderCreation } from './group-folder-creation'
import { ManagedWorktreeCreation } from './managed-worktree-creation'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { WorkspaceCreations, WorkspaceCreationsDeps } from './workspace-creations-contract'
import {
  WorktreeCreateIdempotencyLedger,
  type WorktreeCreateDedupeOptions
} from './worktree-create-idempotency'

export class WorkspaceCreationsPart implements WorkspaceCreations {
  readonly pendingCreatedWorktrees = new Map<WorkspaceIdentity, Worktree>()

  // A phone changing networks or a CLI retry after a timeout repeats the same create.
  private readonly worktreeCreateIdempotency = new WorktreeCreateIdempotencyLedger()

  private readonly createdWorktreeTerminals = new CreatedWorktreeTerminals({
    getPtyController: () => this.deps.ptyHost.ptyController,
    isSetupTabAutoCloseEnabled: () => this.isSetupTabAutoCloseEnabled(),
    expectSetupTabAutoClose: (worktreeId, token) => this.expectSetupTabAutoClose(worktreeId, token),
    getNotifier: () => this.deps.window.notifier,
    getGraphStatus: () => this.deps.window.graphStatus,
    hasAuthoritativeWindow: () => this.deps.window.hasAuthoritativeWindow(),
    createTerminal: (...args) => this.deps.launches.createTerminal(...args),
    pasteStartupDraft: (handle, draft) =>
      this.deps.startupPrompts.pasteStartupDraftWhenReady(handle, draft),
    deliverStartupFollowup: (...args) => this.deps.startupPrompts.deliverStartupFollowup(...args),
    provisionTerminals: (...args) => this.provisionManagedWorktreeTerminals(...args)
  })

  private readonly groupFolderCreation = new GroupFolderCreation(
    {
      requireStore: () => this.deps.host.requireStore(),
      toResolvedWorktree: (workspace) =>
        this.deps.catalog.folderWorkspaceToResolvedWorktree(workspace),
      resolveLaunchScope: (...args) =>
        this.deps.catalog.resolveTerminalWorkspaceLaunchScope(...args),
      readSetupTrust: () => readUnattendedSetupTrustContext(this.deps.commands, this.deps.catalog),
      waitForSetup: (handle, signal) => this.waitForSetupTerminalCompletion(handle, signal)
    },
    this.createdWorktreeTerminals
  )

  private readonly worktreeCreation: ManagedWorktreeCreation
  private readonly setupTabAutoClose: RuntimeSetupTabAutoClose

  constructor(private readonly deps: WorkspaceCreationsDeps) {
    this.setupTabAutoClose = new RuntimeSetupTabAutoClose(deps)
    this.worktreeCreation = new ManagedWorktreeCreation(
      {
        requireStore: () => deps.host.requireStore(),
        resolveRepo: (selector) => deps.catalog.resolveRepoSelector(selector),
        getLifecycle: () => deps.workspaces.workspaceLifecycle,
        lineage: {
          resolve: (input, childRepo) =>
            deps.projects.resolveLineageForWorktreeCreate(input, childRepo),
          record: (worktree, resolution) =>
            deps.projects.recordCreatedWorktreeLineage(worktree, resolution)
        },
        noteWorkspaceCreated: (worktree) => this.noteWorkspaceCreated(worktree),
        canShowSetupTerminal: () =>
          deps.window.authoritativeWindowId !== null || Boolean(deps.ptyHost.ptyController?.spawn),
        gitOptions: {
          local: (repo) => deps.catalog.getLocalGitExecutionOptionArgs(repo)[0],
          hostedReview: (repo) => deps.catalog.getHostedReviewExecutionOptions(repo)
        },
        changes: {
          invalidateWorktrees: () => deps.catalog.invalidateResolvedWorktreeCache(),
          invalidateScan: (repoId) => deps.catalog.invalidateWorktreeScanCacheForRepo(repoId),
          notifyWorktrees: (repoId) => deps.events.notifyWorktreesChanged(repoId),
          emitLifecycle: (event) => deps.events.emitWorktreeLifecycle(event)
        }
      },
      deps.startupPrompts.startupPlans,
      this.createdWorktreeTerminals,
      deps.events.workspaceNavigation,
      deps.workspaces.remoteFetches
    )
  }

  createManagedWorktree(args: RuntimeManagedWorktreeCreateArgs): Promise<CreateWorktreeResult> {
    return this.worktreeCreation.create(args)
  }

  /** Repeats of a create that worked share its answer; a failed one is forgotten, so a retry starts afresh. */
  dedupeWorktreeCreate<T>(
    options: WorktreeCreateDedupeOptions,
    run: () => Promise<T>,
    worktreeIdOf?: (result: T) => string
  ): Promise<T> {
    return this.worktreeCreateIdempotency.run(options, run, worktreeIdOf)
  }

  forgetWorktreeCreate(worktreeId: string): void {
    this.worktreeCreateIdempotency.forgetWorktree(worktreeId)
  }

  finishGroupFolderCreation(
    ...args: Parameters<GroupFolderCreation['finish']>
  ): ReturnType<GroupFolderCreation['finish']> {
    return this.groupFolderCreation.finish(...args)
  }

  async provisionManagedWorktreeTerminals(
    args: Parameters<typeof provisionWorktreeTerminals>[1],
    createdWorktree?: Worktree
  ): Promise<{ setupSpawned: boolean; setupTerminalHandle: string | null; failed?: true }> {
    return provisionWorktreeTerminals(this.terminalProvisioningHost(createdWorktree), args)
  }

  waitForSetupTerminalCompletion(
    handle: string,
    signal?: AbortSignal
  ): Promise<{ exitCode: number | null }> {
    return this.deps.workers.setupTerminals.waitForCompletion(handle, signal)
  }

  armSetupTabAutoClose(
    ptyId: string,
    completionToken: string,
    options?: { handle?: string }
  ): void {
    this.setupTabAutoClose.arm(ptyId, completionToken, options)
  }

  expectSetupTabAutoClose(worktreeId: string, completionToken: string): void {
    this.setupTabAutoClose.expect(worktreeId, completionToken)
  }

  isSetupTabAutoCloseEnabled(): boolean {
    return this.setupTabAutoClose.isEnabled()
  }

  adoptRegisteredPtyForSetupAutoClose(ptyId: string, worktreeId: string): void {
    this.setupTabAutoClose.adoptRegisteredPty(ptyId, worktreeId)
  }

  noteSpawnCommittedForSetupAutoClose(ptyId: string): void {
    this.setupTabAutoClose.noteSpawnCommitted(ptyId)
  }

  forgetSetupAutoCloseOnPtyExit(ptyId: string, exitIncarnationId?: string): void {
    this.setupTabAutoClose.forgetOnPtyExit(ptyId, exitIncarnationId)
  }

  /** Tells ownership about a new worktree before the Git scan finds it, so its terminals open in its project's window. */
  async noteWorkspaceCreated(worktree: Worktree): Promise<void> {
    const { windowOwnership } = this.deps.window
    if (!windowOwnership.hasSecondaryClaims()) {
      return
    }
    const hostId = normalizeExecutionHostId(worktree.hostId) ?? LOCAL_EXECUTION_HOST_ID
    const owned = worktree.hostId === hostId ? worktree : { ...worktree, hostId }
    this.pendingCreatedWorktrees.set(workspaceIdentityOf(hostId, owned.id), owned)
    await windowOwnership.reconcileCreatedWorktree(hostId, owned.id, owned.instanceId)
  }

  clearPendingCreatedWorktrees(): void {
    this.pendingCreatedWorktrees.clear()
  }

  forgetPendingCreatedWorktree(gone: Parameters<typeof prunePendingWorktreesForItemGone>[1]): void {
    prunePendingWorktreesForItemGone(this.pendingCreatedWorktrees, gone)
  }

  prunePendingCreatedWorktreesFromScan(): void {
    prunePendingWorktreesFromScan(
      this.pendingCreatedWorktrees,
      this.deps.sidebar.workspaceRows?.resolvedWorktrees() ??
        this.deps.catalog.resolvedWorktrees.peek()?.worktrees
    )
  }

  private terminalProvisioningHost(createdWorktree?: Worktree): WorktreeTerminalProvisioningHost {
    const { host, records, ptyHost, launches, workers, workspaces } = this.deps
    return {
      canSpawn: () => Boolean(ptyHost.ptyController?.spawn),
      createTerminal: (selector, options) =>
        launches.createTerminal(selector, options, createdWorktree),
      setTabTitle: (handle, title) => workspaces.provisionedTabs.setTitle(handle, title),
      setTabColor: (handle, color) => workspaces.provisionedTabs.setColor(handle, color),
      getSetupTerminalTitle: () => host.inputs.getSetupTerminalTitle(),
      applyDefaultTabs: (worktreeId, tabs) =>
        workspaces.provisionedTabs.applyDefaults(worktreeId, tabs),
      expectAgentTab: (worktreeId) => launches.expectAgentTab(worktreeId),
      getPtyId: (handle) => records.getTerminalPtyIdForHandle(handle) ?? undefined,
      recordSetupCompletionToken: (ptyId, token) => workers.expectSetupCompletion(ptyId, token),
      isSetupAutoCloseEnabled: () => this.isSetupTabAutoCloseEnabled(),
      armSetupAutoClose: (ptyId, token, options) => this.armSetupTabAutoClose(ptyId, token, options)
    }
  }
}
