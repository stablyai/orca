import { OrcaRuntimeWithForegroundInspection } from './workspace-foreground-inspection'
import {
  type RuntimeNavigationTarget,
  navigationTargetsClients,
  navigationTargetsHost,
  resolveRuntimeNavigationTarget
} from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { phoneWakeReport } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  type WorktreeStartupDraftPaste,
  type WorktreeStartupFollowup,
  buildWorktreeStartupForAgent,
  buildWorktreeStartupForDraft,
  resolveWorktreeStartupDraftAgent
} from './runtime-worktree-agent-startup'
import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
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
import type { RpcCallerScope } from '../../rpc/callers/rpc-caller-scope'

type HostWindowOutcome = 'requested' | 'none' | 'unavailable'

export abstract class OrcaRuntimeWithActivateManagedWorktree extends OrcaRuntimeWithForegroundInspection {
  protected abstract toAgentSessionOptions(
    preferences: AgentLaunchPreferences | undefined
  ): Record<string, string> | undefined
  protected abstract getWorktreeStartupReadinessHost(): WorktreeStartupReadinessHost
  protected abstract getWorktreeTerminalProvisioningHost(
    createdWorktree?: Worktree
  ): WorktreeTerminalProvisioningHost

  /** Whether a window holds the live graph, so a focus request reaches a mounted renderer. */
  canFocusManagedWorktree(): boolean {
    return this.graphStatus === 'ready' && this.hasAuthoritativeWindow()
  }

  /** Selects an existing worktree in the host window; unlike activation it never wakes a VM or provisions terminals. */
  async focusManagedWorktree(worktreeSelector: string): Promise<void> {
    const worktree = await this.resolveGitWorktreeSelector(worktreeSelector)
    this.notifyHostActivateWorktree(worktree.repoId, worktree.id)
  }

  async activateManagedWorktree(
    worktreeSelector: string,
    opts: {
      notifyClients?: boolean
      clientKind?: 'mobile' | 'runtime'
      navigation?: RuntimeNavigationTarget
      /** Whose read clears the unread mark: a teammate's leaves the owner's (rule 6). */
      reader: RpcCallerScope | undefined
    }
  ): Promise<{
    repoId: string
    worktreeId: string
    activated: boolean
    /** unsupported-headless means no renderer holds wake records; clients must not claim agents resumed. */
    sleepingAgentWake: 'requested' | 'unsupported-headless' | 'not-applicable'
    /** Request delivery to the host window, without an acknowledgement of navigation. */
    hostWindow?: HostWindowOutcome
  }> {
    this.assertGraphReady()
    const worktree = await this.resolveGitWorktreeSelector(worktreeSelector)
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
    let hostWindow: HostWindowOutcome | undefined
    if (targetsHost || targetsClients) {
      // Inactive renderer-owned panes may need desktop activation to gain PTYs.
      if (targetsHost) {
        const requested = this.notifyHostActivateWorktree(repo.id, worktree.id)
        hostWindow = requested
          ? 'requested'
          : this.hasAuthoritativeWindow()
            ? 'unavailable'
            : 'none'
      }
      if (targetsClients) {
        this.notifyClientsActivateWorktree(repo.id, worktree.id, undefined, navigation)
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

  /** Use buildStartupForDraft's selection so launches can name the agent before creation. */
  async resolveStartupDraftAgent(repo: Repo, requestedAgent?: TuiAgent): Promise<TuiAgent | null> {
    if (!this.store) {
      return null
    }
    return resolveWorktreeStartupDraftAgent({
      repo,
      settings: this.store.getSettings(),
      ...(requestedAgent ? { requestedAgent } : {})
    })
  }

  protected async buildStartupForDraft(
    repo: Repo,
    draft: string,
    requestedAgent?: TuiAgent,
    launchSource?: string,
    inputs?: {
      createdWithAgent?: TuiAgent
      startupAgentArgs?: string | null
      startupSessionOptions?: Parameters<typeof buildWorktreeStartupForDraft>[0]['sessionOptions']
      startupLaunchPreferences?: AgentLaunchPreferences
    }
  ): ReturnType<typeof buildWorktreeStartupForDraft> {
    if (!this.store) {
      return null
    }
    return buildWorktreeStartupForDraft({
      repo,
      draft,
      originalAgent: inputs?.createdWithAgent ?? requestedAgent,
      agentArgs: inputs?.startupAgentArgs,
      sessionOptions:
        inputs?.startupSessionOptions ??
        this.toAgentSessionOptions(inputs?.startupLaunchPreferences),
      ...(requestedAgent ? { requestedAgent } : {}),
      ...(launchSource ? { launchSource } : {}),
      settings: this.store.getSettings(),
      getLaunchRuntime: (agent) => this.resolveStartupAgentLaunchRuntime(repo, agent)
    })
  }

  protected buildStartupForAgent(
    repo: Repo,
    agent: TuiAgent,
    prompt: string | undefined,
    launchPreferences?: AgentLaunchPreferences,
    launchInputs?: {
      agentArgs?: string | null
      sessionOptions?: Parameters<typeof buildWorktreeStartupForAgent>[0]['sessionOptions']
      extraAgentArgs?: string
      suppressStartupUpdatePrompt?: boolean
      launchSource?: string
      onPromptCarry?: (carried: boolean) => void
      forceLine?: true
      /** The existing workspace it starts in; absent is a new workspace of `repo`. */
      launchScope?: TerminalWorkspaceLaunchScope
    }
  ): ReturnType<typeof buildWorktreeStartupForAgent> {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    return buildWorktreeStartupForAgent({
      repo,
      agent,
      ...(prompt !== undefined ? { prompt } : {}),
      ...(launchPreferences ? { launchPreferences } : {}),
      ...(launchInputs?.agentArgs !== undefined ? { agentArgs: launchInputs.agentArgs } : {}),
      ...(launchInputs?.sessionOptions ? { sessionOptions: launchInputs.sessionOptions } : {}),
      ...(launchInputs?.extraAgentArgs ? { extraAgentArgs: launchInputs.extraAgentArgs } : {}),
      ...(launchInputs?.suppressStartupUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {}),
      ...(launchInputs?.launchSource ? { launchSource: launchInputs.launchSource } : {}),
      ...(launchInputs?.onPromptCarry ? { onPromptCarry: launchInputs.onPromptCarry } : {}),
      ...(launchInputs?.forceLine ? { forceLine: true } : {}),
      settings: this.store.getSettings(),
      getLaunchRuntime: (agent) =>
        this.resolveStartupAgentLaunchRuntime(repo, agent, launchInputs?.launchScope),
      toSessionOptions: (preferences) => this.toAgentSessionOptions(preferences)
    })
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
        readPtyFreshComposerHold(this.ptysById.get(ptyId), this.readLiveTerminalScreenLines(ptyId))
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
