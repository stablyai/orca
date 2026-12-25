import { OrcaRuntimeWithListManagedWorktrees } from '../managed-workspace-operations'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type {
  WorktreeStartupDraftPaste,
  WorktreeStartupFollowup
} from './runtime-worktree-agent-startup'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { awaitedChatTabCommand } from '../../terminal/launch/awaited-agent-tab-placement'
import type {
  RuntimeLayoutApplyRun,
  WindowLayoutCommand
} from '../../terminal/layout/runtime-layout-apply'
import { prefetchRuntimeWorktreeCreateBase } from '../creation/runtime-worktree-create-base-prefetch'
import { GroupFolderCreation } from '../creation/group-folder-creation'
import { readUnattendedSetupTrustContext } from '../../../workspace-hooks/effective-hook-config'
import { CreatedWorktreeTerminals } from './created-worktree-terminals'
import { ManagedWorktreeActivation } from './managed-worktree-activation'
import { ProvisionedTabLayout } from './provisioned-tab-layout'
import { WorktreeStartupPlans } from './worktree-startup-plans'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorktreeLineageResolution } from '../lineage/runtime-worktree-lineage-resolution'
import { recordCreatedWorktreeLineage as recordCreatedWorktreeLineageState } from '../lineage/runtime-worktree-lineage-recording'
import {
  deliverStartupFollowupPrompt,
  type StartupFollowupPromptOptions,
  type WorktreeStartupReadinessHost
} from './runtime-worktree-startup-readiness'
import {
  provisionWorktreeTerminals,
  type WorktreeTerminalProvisioningHost
} from './runtime-worktree-terminal-provisioning'
import { waitForTerminalComposer } from '../../terminal/wait/terminal-composer-lifetime'
import { pasteStartupDraftInCustody } from './startup-draft-custody'
import {
  readPtyFreshComposerHold,
  waitForFreshComposerOnPty,
  watchLaunchComposer,
  type FreshComposerPtyHost
} from '../../terminal/wait/launch-composer-watch'
import type {
  ManagedWorktreeActivationOptions,
  ManagedWorktreeActivationResult
} from './managed-worktree-activation-contract'

export abstract class OrcaRuntimeWithActivateManagedWorktree extends OrcaRuntimeWithListManagedWorktrees {
  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  protected abstract applyRoutedLayoutCommand(
    command: WindowLayoutCommand,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply>

  protected readonly startupPlans = new WorktreeStartupPlans({
    getStore: () => this.store,
    launchEnvFor: (agent) => this.accounts.hostLaunchEnvFor(agent),
    resolveLaunchRuntime: (...args) => this.resolveStartupAgentLaunchRuntime(...args)
  })

  private readonly provisionedTabs = new ProvisionedTabLayout({
    applyLayoutCommand: (command) => this.applyLayoutCommand(command),
    hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
    applyHeadlessTabProps: (...args) => this.publishedHeadlessTabs.setProps(...args),
    getLivePty: (handle) => this.getLivePtyForHandle(handle)?.pty,
    tabIdOf: (pty) => this.paneOfPty(pty).tabId,
    getLiveLeaf: (handle) => this.getLiveLeafForHandle(handle).leaf
  })

  private readonly activation = new ManagedWorktreeActivation(
    {
      assertGraphReady: () => this.graphAuthority.assertReady(),
      getStore: () => this.store,
      resolveWorktree: (selector) => this.resolveGitWorktreeSelector(selector),
      wakeWorkspaceVm: (worktreeId) => this.wakeWorkspaceVm(worktreeId),
      notifyWorktreesChanged: (repoId) => this.notifyWorktreesChanged(repoId),
      hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
      refreshPhoneTabs: async (worktreeId) => {
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
          allowAttachedWindow: true
        })
        await this.refreshMobileSessionPtyRecords()
        this.notifyMobileSessionTabsChanged(worktreeId)
      },
      queueSleepingAgentWake: (worktreeId) => this.queueSleepingAgentWake(worktreeId),
      mainHoldsSleptPane: (worktreeId, paneKey) => this.mainHoldsSleptPane(worktreeId, paneKey)
    },
    this.workspaceNavigation
  )

  protected readonly createdWorktreeTerminals = new CreatedWorktreeTerminals({
    getPtyController: () => this.ptyController,
    getNotifier: () => this.notifier,
    getGraphStatus: () => this.graphStatus,
    hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
    createTerminal: (...args) => this.createTerminal(...args),
    pasteStartupDraft: (handle, draft) => this.pasteStartupDraftWhenReady(handle, draft),
    deliverStartupFollowup: (...args) => this.deliverStartupFollowup(...args),
    provisionTerminals: (...args) => this.provisionManagedWorktreeTerminals(...args)
  })

  private readonly groupFolderCreation = new GroupFolderCreation(
    {
      requireStore: () => this.requireStore(),
      toResolvedWorktree: (workspace) => this.folderWorkspaceToResolvedWorktree(workspace),
      resolveLaunchScope: (...args) => this.resolveTerminalWorkspaceLaunchScope(...args),
      readSetupTrust: () => readUnattendedSetupTrustContext(this),
      waitForSetup: (handle, signal) => this.waitForSetupTerminalCompletion(handle, signal)
    },
    this.createdWorktreeTerminals
  )

  protected finishGroupFolderCreation(...args: Parameters<GroupFolderCreation['finish']>) {
    return this.groupFolderCreation.finish(...args)
  }

  activateManagedWorktree(
    worktreeSelector: string,
    opts: ManagedWorktreeActivationOptions
  ): Promise<ManagedWorktreeActivationResult> {
    return this.activation.activate(worktreeSelector, opts)
  }

  resolveStartupDraftAgent(repo: Repo, requestedAgent?: TuiAgent): Promise<TuiAgent | null> {
    return this.startupPlans.resolveDraftAgent(repo, requestedAgent)
  }

  protected recordCreatedWorktreeLineage(
    worktree: Pick<Worktree, 'id' | 'instanceId'>,
    lineageResolution: WorktreeLineageResolution
  ): ReturnType<typeof recordCreatedWorktreeLineageState> {
    return recordCreatedWorktreeLineageState(this.store, worktree, lineageResolution)
  }

  protected pasteStartupDraftWhenReady(
    handle: string,
    draft: WorktreeStartupDraftPaste,
    onNotPasted?: () => void
  ): void {
    pasteStartupDraftInCustody(
      {
        readiness: this.getWorktreeStartupReadinessHost(),
        waiters: this.terminalWaiters,
        readPty: (ptyId) => this.ptysById.get(ptyId),
        lifecycleSignal: (ptyId) => this.ptyGenerations.signal(ptyId),
        isStopRequested: (ptyId) => this.isPtyStopRequested(ptyId),
        readForeground: (ptyId, agent) =>
          this.ptysById.get(ptyId)?.connectionId
            ? this.readCommandMarkForeground(ptyId, agent)
            : this.readLaunchedAgentForeground(ptyId, agent),
        assertRewrittenAllowed: (text) => this.terminalResumeScopes.assertRewrittenTextAllowed(text)
      },
      handle,
      draft,
      onNotPasted
    )
  }

  /** Before first input only: await composer readiness without startup dialogs or Codex provisional headers. stopOnDialog returns early for the caller's idle report. */
  async waitForFreshWorkerComposer(
    handle: string,
    agent: TuiAgent,
    timeoutMs: number,
    {
      requireComposerMarker = true,
      stopOnDialog = false,
      signal
    }: { requireComposerMarker?: boolean; stopOnDialog?: boolean; signal?: AbortSignal } = {}
  ): Promise<RuntimeTerminalWait> {
    return waitForTerminalComposer(
      {
        handle,
        getTarget: () => this.getTerminalPtyForHandle(handle).pty,
        buildResult: () => this.buildTuiIdleProbeResult(handle, null),
        waiters: this.terminalWaiters,
        signal
      },
      (target, stop) =>
        waitForFreshComposerOnPty(this.freshComposerPtyHost(), target.ptyId, agent, timeoutMs, {
          requireComposerMarker,
          stopOnDialog,
          stop
        })
    )
  }

  /** Hold submits to a fresh launch of `agent` until its composer is up (launch-composer-watch.ts). */
  watchLaunchComposer(ptyId: string, agent: TuiAgent | null): void {
    watchLaunchComposer(this.launchComposerReadyByPtyId, this.freshComposerPtyHost(), ptyId, agent)
  }

  private freshComposerPtyHost(): FreshComposerPtyHost {
    return {
      readiness: this.getWorktreeStartupReadinessHost(),
      readForeground: (ptyId, agent) => this.readLaunchedAgentForeground(ptyId, agent),
      readHold: (ptyId) =>
        readPtyFreshComposerHold(this.ptysById.get(ptyId), this.terminalScreens.readLines(ptyId))
    }
  }

  deliverStartupFollowup(
    handle: string,
    followup: WorktreeStartupFollowup,
    options?: StartupFollowupPromptOptions
  ): Promise<boolean> {
    const host = this.getWorktreeStartupReadinessHost()
    return deliverStartupFollowupPrompt(this, host, handle, followup, options)
  }

  deliverStartupDraft(handle: string, draft: WorktreeStartupDraftPaste): void {
    this.pasteStartupDraftWhenReady(handle, draft)
  }

  protected getWorktreeStartupReadinessHost(): WorktreeStartupReadinessHost {
    return {
      getPtyId: (handle) => this.getLivePtyForHandle(handle)?.pty.ptyId ?? null,
      getForegroundProcess: (ptyId) => this.ptyController!.getForegroundProcess(ptyId),
      hasChildProcesses: (ptyId) =>
        this.ptyController!.hasChildProcesses?.(ptyId) ?? Promise.resolve(false),
      subscribeToData: (ptyId, listener) => this.subscribeToTerminalData(ptyId, listener),
      readRecentOutput: (ptyId) => this.recentPtyOutputs.read(ptyId),
      write: (ptyId, data, inputKind) => this.ptyController?.write(ptyId, data, inputKind)
    }
  }

  protected getWorktreeTerminalProvisioningHost(
    createdWorktree?: Worktree
  ): WorktreeTerminalProvisioningHost {
    return {
      canSpawn: () => Boolean(this.ptyController?.spawn),
      createTerminal: (selector, options) =>
        this.createTerminal(selector, options, createdWorktree),
      setTabTitle: (handle, title) => this.provisionedTabs.setTitle(handle, title),
      setTabColor: (handle, color) => this.provisionedTabs.setColor(handle, color),
      getSetupTerminalTitle: () => this.getSetupTerminalTitle(),
      applyDefaultTabs: (worktreeId, tabs) => this.provisionedTabs.applyDefaults(worktreeId, tabs),
      expectAgentTab: (worktreeId) => this.workspacesAwaitingAgentTab.add(worktreeId),
      getPtyId: (handle) => this.getTerminalPtyIdForHandle(handle) ?? undefined,
      recordSetupCompletionToken: (ptyId, token) =>
        this.setupCompletionTokenByPtyId.set(ptyId, token)
    }
  }

  /** Main's chat queue and a client's own open both pass here; the marker lasts until a chat opens. */
  protected async applyPlacingAwaitedChat(
    command: WindowLayoutCommand,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply> {
    if (
      command.type !== 'openAgentSessionTab' ||
      !this.workspacesAwaitingAgentTab.has(command.workspace)
    ) {
      return this.applyRoutedLayoutCommand(command, run)
    }
    const saved = this.getWorkspaceSessionForWorktree(command.workspace)
    const reply = await this.applyRoutedLayoutCommand(awaitedChatTabCommand(command, saved), run)
    if (reply.ok) {
      this.workspacesAwaitingAgentTab.delete(command.workspace)
    }
    return reply
  }

  async provisionManagedWorktreeTerminals(
    args: Parameters<typeof provisionWorktreeTerminals>[1],
    createdWorktree?: Worktree
  ): Promise<{ setupSpawned: boolean; setupTerminalHandle: string | null; failed?: true }> {
    return provisionWorktreeTerminals(
      this.getWorktreeTerminalProvisioningHost(createdWorktree),
      args
    )
  }

  prefetchManagedWorktreeCreateBase(args: {
    repoSelector: string
    baseBranch?: string
  }): Promise<void> {
    return prefetchRuntimeWorktreeCreateBase({
      ...args,
      store: this.store,
      resolveRepo: (selector) => this.resolveRepoSelector(selector),
      remoteFetches: this.remoteFetches
    })
  }
}
