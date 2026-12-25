import { OrcaRuntimeWithForegroundInspection } from './workspace-foreground-inspection'
import {
  navigationTargetsClients,
  navigationTargetsHost,
  resolveRuntimeNavigationTarget
} from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { phoneWakeReport } from '../../../../shared/workspace/lifecycle/workspace-sleep'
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
import { worktreeRowTarget } from '../../../persistence/host-qualified-worktree-meta'
import {
  readPtyFreshComposerHold,
  waitForFreshComposerOnPty,
  watchLaunchComposer,
  type FreshComposerPtyHost
} from '../../terminal/wait/launch-composer-watch'
import { ownsHostReadMarks } from '../../../bots/team-share/teammate-rules'
import type {
  ManagedWorktreeActivationOptions,
  ManagedWorktreeActivationResult
} from './managed-worktree-activation-contract'

export abstract class OrcaRuntimeWithActivateManagedWorktree extends OrcaRuntimeWithForegroundInspection {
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

  async activateManagedWorktree(
    worktreeSelector: string,
    opts: ManagedWorktreeActivationOptions
  ): Promise<ManagedWorktreeActivationResult> {
    this.assertGraphReady()
    const worktree = await this.resolveGitWorktreeSelector(worktreeSelector)
    opts.signal?.throwIfAborted()
    opts.plugin?.assertActive?.()
    const repo = this.store?.getRepo(worktree.repoId)
    if (!repo) {
      throw new Error('repo_not_found')
    }
    // A workspace this host runs on a recipe VM (over its SSH target) wakes with its opening;
    // the wake can outlast activation, so it runs on its own and records its failure.
    void this.wakeWorkspaceVm(worktree.id).catch((error: unknown) =>
      console.warn('[runtime] workspace VM wake failed', error)
    )
    const navigation = resolveRuntimeNavigationTarget({ ...opts, defaultTarget: 'host' })
    const targetsHost = navigationTargetsHost(navigation)
    const targetsClients = navigationTargetsClients(navigation)

    const target = this.store ? worktreeRowTarget(this.store, worktree) : undefined
    if (
      !targetsHost &&
      ownsHostReadMarks(opts.reader) &&
      target &&
      this.store?.getWorktreeMetaForHost?.(target.id, target.hostId)?.isUnread
    ) {
      // Mobile/web activation bypasses renderer selection, so main must acknowledge unread state.
      this.store.setWorktreeMeta(target, { isUnread: false })
      this.notifyWorktreesChanged(repo.id)
    }

    let sleepingAgentWake: 'requested' | 'unsupported-headless' | 'not-applicable' =
      'not-applicable'
    let hostWindow: ManagedWorktreeActivationResult['hostWindow']
    if (targetsHost || targetsClients) {
      // Inactive renderer-owned panes may need desktop activation to gain PTYs.
      if (targetsHost) {
        const requested = this.workspaceNavigation.activateOnHost(
          repo.id,
          worktree.id,
          undefined,
          undefined,
          undefined,
          undefined,
          {
            hostId: getRepoExecutionHostId(repo),
            ...(opts.plugin && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
              ? { allowRuntimeEnvironment: true as const }
              : {})
          }
        )
        hostWindow = requested
          ? 'requested'
          : this.hasAuthoritativeWindow()
            ? 'unavailable'
            : 'none'
      }
      if (targetsClients) {
        this.workspaceNavigation.activateOnClients(repo.id, worktree.id, undefined, navigation)
      }
    }
    if (!targetsHost) {
      // Refresh phone surfaces without navigating attached desktops.
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktree.id, {
        allowAttachedWindow: true
      })
      await this.refreshMobileSessionPtyRecords()
      this.notifyMobileSessionTabsChanged(worktree.id)
      // Why: main resumes a workspace sleep's agents; only a window wakes its own hibernation.
      if (opts.clientKind === 'mobile') {
        // Not awaited: behind a running sleep it would outlast the phone's request timeout.
        const worktreeId = worktree.id
        void this.queueSleepingAgentWake(worktreeId)
        // Wake records live in the repo host's partition, including SSH.
        const records = this.store?.getWorkspaceSession?.(getRepoExecutionHostId(repo))
        sleepingAgentWake = phoneWakeReport(
          records?.sleepingAgentSessionsByPaneKey,
          worktreeId,
          Boolean(this.hasAuthoritativeWindow()),
          (paneKey) => this.mainHoldsSleptPane(worktreeId, paneKey)
        )
      }
    }
    return {
      repoId: repo.id,
      worktreeId: worktree.id,
      activated: true,
      sleepingAgentWake,
      ...(hostWindow ? { hostWindow } : {})
    }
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
        lifecycleSignal: (ptyId) => this.getPtyLifecycleSignal(ptyId),
        isStopRequested: (ptyId) => this.isPtyStopRequested(ptyId),
        readForeground: (ptyId, agent) =>
          this.ptysById.get(ptyId)?.connectionId
            ? this.readCommandMarkForeground(ptyId, agent)
            : this.readLaunchedAgentForeground(ptyId, agent),
        assertRewrittenAllowed: (text) => this.assertRewrittenTerminalTextAllowed(text)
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
      readRecentOutput: (ptyId) => this.recentPtyOutputById.get(ptyId)?.read(),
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
}
