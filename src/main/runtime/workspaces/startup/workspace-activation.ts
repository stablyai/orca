import { OrcaRuntimeWithForegroundInspection } from './workspace-foreground-inspection'
import { claimQuietWake } from '../../../ephemeral-vm/quiet-wakes'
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
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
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

export abstract class OrcaRuntimeWithActivateManagedWorktree extends OrcaRuntimeWithForegroundInspection {
  protected abstract toAgentSessionOptions(
    preferences: AgentLaunchPreferences | undefined
  ): Record<string, string> | undefined
  protected abstract getWorktreeStartupReadinessHost(): WorktreeStartupReadinessHost
  protected abstract getWorktreeTerminalProvisioningHost(
    createdWorktree?: Worktree
  ): WorktreeTerminalProvisioningHost

  async activateManagedWorktree(
    worktreeSelector: string,
    opts: {
      notifyClients?: boolean
      clientKind?: 'mobile' | 'runtime'
      navigation?: RuntimeNavigationTarget
    } = {}
  ): Promise<{
    repoId: string
    worktreeId: string
    activated: boolean
    /** unsupported-headless means no renderer holds wake records; clients must not claim agents resumed. */
    sleepingAgentWake: 'requested' | 'unsupported-headless' | 'not-applicable'
  }> {
    this.assertGraphReady()
    const worktree = await this.resolveGitWorktreeSelector(worktreeSelector)
    const repo = this.store?.getRepo(worktree.repoId)
    if (!repo) {
      throw new Error('repo_not_found')
    }
    // A workspace this host runs on a recipe VM (over its SSH target) wakes with its opening;
    // the wake can outlast activation, so it runs on its own and records its failure. Opening it
    // claims any wake started on intent (no failure is hidden, no short idle window).
    claimQuietWake(worktree.id)
    void this.wakeWorkspaceVm(worktree.id).catch((error: unknown) =>
      console.warn('[runtime] workspace VM wake failed', error)
    )
    const navigation = resolveRuntimeNavigationTarget({ ...opts, defaultTarget: 'host' })
    const targetsHost = navigationTargetsHost(navigation)
    const targetsClients = navigationTargetsClients(navigation)

    const target = this.store ? worktreeRowTarget(this.store, worktree) : undefined
    if (
      !targetsHost &&
      target &&
      this.store?.getWorktreeMetaForHost?.(target.id, target.hostId)?.isUnread
    ) {
      // Mobile/web activation bypasses renderer selection, so main must acknowledge unread state.
      this.store.setWorktreeMeta(target, { isUnread: false })
      this.notifyWorktreesChanged(repo.id)
    }

    let sleepingAgentWake: 'requested' | 'unsupported-headless' | 'not-applicable' =
      'not-applicable'
    if (targetsHost || targetsClients) {
      // Inactive renderer-owned panes may need desktop activation to gain PTYs.
      if (targetsHost) {
        this.notifyHostActivateWorktree(repo.id, worktree.id)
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
          Boolean(this.getAvailableAuthoritativeWindow())
        )
      }
    }
    return { repoId: repo.id, worktreeId: worktree.id, activated: true, sleepingAgentWake }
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

  protected pasteStartupDraftWhenReady(handle: string, draft: WorktreeStartupDraftPaste): void {
    pasteStartupDraftInCustody(
      {
        readiness: this.getWorktreeStartupReadinessHost(),
        waiters: this.terminalWaiters,
        readPty: (ptyId) => this.ptysById.get(ptyId),
        lifecycleSignal: (ptyId) => this.getPtyLifecycleSignal(ptyId),
        isStopRequested: (ptyId) => this.isPtyStopRequested(ptyId)
      },
      handle,
      draft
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
    watchLaunchComposer(
      this.launchComposerReadyByPtyId,
      this.freshComposerPtyHost(),
      ptyId,
      agent,
      {
        readLaunchedAgentForeground: (id, launched) =>
          this.readLaunchedAgentForeground(id, launched),
        subscribeToTerminalData: (id, listener) => this.subscribeToTerminalData(id, listener),
        readRecentTerminalOutput: (id) => this.readRecentTerminalOutput(id)
      }
    )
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

  async provisionManagedWorktreeTerminals(
    args: {
      worktreeSelector: string
      worktreeId: string
      worktreePath: string
      setup?: CreateWorktreeResult['setup']
      defaultTabs?: CreateWorktreeResult['defaultTabs']
      primaryTerminalHandle?: string | null
      hasStartupTerminal: boolean
      setupOnly?: boolean
      setupCommandPlatform: 'windows' | 'posix'
      observeSetupCompletion?: boolean
      // Pass the setup wrapper that the agent awaits; a bare runner would execute a different script.
      wrappedSetupCommand?: string
      // Background provisioning must not move the user's sidebar selection.
      surfaceOwner?: false
      /** The create was the user's act: its terminals may start a stopped WSL distro. */
      wslUserAct?: true
    },
    createdWorktree?: Worktree
  ): Promise<{ setupSpawned: boolean; setupTerminalHandle: string | null; failed?: true }> {
    return provisionWorktreeTerminals(
      this.getWorktreeTerminalProvisioningHost(createdWorktree),
      args
    )
  }
}
