import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeTerminalWait } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { NativeChatLaunchDraftOwner } from '../../agent-session/launch/native-chat-launch-draft-owner'
import { RuntimeNativeChatDraftResolutions } from '../../agent-session/launch/runtime-native-chat-draft-resolutions'
import { readAgentSubmitInput } from '../../terminal/input/agent-submit-input'
import {
  readPtyFreshComposerHold,
  type FreshComposerPtyHost,
  waitForFreshComposerOnPty,
  watchLaunchComposer
} from '../../terminal/wait/launch-composer-watch'
import { waitForTerminalComposer } from '../../terminal/wait/terminal-composer-lifetime'
import type {
  WorktreeStartupDraftPaste,
  WorktreeStartupFollowup
} from './runtime-worktree-agent-startup'
import {
  deliverStartupFollowupPrompt,
  type StartupFollowupPromptOptions,
  type WorktreeStartupReadinessHost
} from './runtime-worktree-startup-readiness'
import { pasteStartupDraftInCustody } from './startup-draft-custody'
import type { StartupPrompts, StartupPromptsDeps } from './startup-prompts-contract'
import { WorktreeStartupPlans } from './worktree-startup-plans'

export class StartupPromptsPart implements StartupPrompts {
  readonly nativeChatDraftResolutions: RuntimeNativeChatDraftResolutions
  readonly getNativeChatLaunchDraftResolutionClientEventSnapshot: StartupPrompts['getNativeChatLaunchDraftResolutionClientEventSnapshot']
  readonly startupPlans: WorktreeStartupPlans

  /** Submits to a fresh launch await its watch, which is dropped once it settles. */
  private readonly launchComposerReadyByPtyId = new Map<string, Promise<boolean>>()

  constructor(private readonly deps: StartupPromptsDeps) {
    this.nativeChatDraftResolutions = createDraftResolutions(deps)
    this.getNativeChatLaunchDraftResolutionClientEventSnapshot =
      this.nativeChatDraftResolutions.snapshot.bind(this.nativeChatDraftResolutions)
    this.startupPlans = new WorktreeStartupPlans({
      getStore: () => deps.host.store,
      resolveLaunchRuntime: (...args) => deps.launches().resolveStartupAgentLaunchRuntime(...args)
    })
  }

  resolveStartupDraftAgent(repo: Repo, requestedAgent?: TuiAgent): Promise<TuiAgent | null> {
    return this.startupPlans.resolveDraftAgent(repo, requestedAgent)
  }

  deliverStartupDraft(handle: string, draft: WorktreeStartupDraftPaste): void {
    this.pasteStartupDraftWhenReady(handle, draft)
  }

  pasteStartupDraftWhenReady(
    handle: string,
    draft: WorktreeStartupDraftPaste,
    onNotPasted?: () => void
  ): void {
    const { records, ptyHost, agents } = this.deps
    pasteStartupDraftInCustody(
      {
        readiness: this.readinessHost(),
        waiters: records.terminalWaiters,
        readPty: (ptyId) => records.ptysById.get(ptyId),
        lifecycleSignal: (ptyId) => records.ptyGenerations.signal(ptyId),
        isStopRequested: (ptyId) => ptyHost.isPtyStopRequested(ptyId),
        readForeground: (ptyId, agent, exact) =>
          exact
            ? agents.readLaunchedAgentForeground(ptyId, agent, exact)
            : records.ptysById.get(ptyId)?.connectionId
              ? agents.readCommandMarkForeground(ptyId, agent)
              : agents.readLaunchedAgentForeground(ptyId, agent),
        readSubmitInput: (ptyId) => readAgentSubmitInput(this.deps, ptyId),
        assertRewrittenAllowed: (text) =>
          records.terminalResumeScopes.assertRewrittenTextAllowed(text)
      },
      handle,
      draft,
      onNotPasted
    )
  }

  deliverStartupFollowup(
    handle: string,
    followup: WorktreeStartupFollowup,
    options?: StartupFollowupPromptOptions
  ): Promise<boolean> {
    return deliverStartupFollowupPrompt(
      this.deps.host.service,
      this.readinessHost(),
      handle,
      followup,
      options
    )
  }

  /** For an agent's first input only. `stopOnDialog` returns early, for a caller that reports the dialog itself. */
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
    const { records, input } = this.deps
    return waitForTerminalComposer(
      {
        handle,
        getTarget: () => records.getTerminalPtyForHandle(handle).pty,
        buildResult: () => input.buildTuiIdleProbeResult(handle, null),
        waiters: records.terminalWaiters,
        signal
      },
      (target, stop) =>
        waitForFreshComposerOnPty(this.freshComposerHost(), target.ptyId, agent, timeoutMs, {
          requireComposerMarker,
          stopOnDialog,
          stop
        })
    )
  }

  watchLaunchComposer(ptyId: string, agent: TuiAgent | null): void {
    watchLaunchComposer(this.launchComposerReadyByPtyId, this.freshComposerHost(), ptyId, agent)
  }

  launchComposerReady(ptyId: string): Promise<boolean> | undefined {
    return this.launchComposerReadyByPtyId.get(ptyId)
  }

  forgetLaunchComposer(ptyId: string): void {
    this.launchComposerReadyByPtyId.delete(ptyId)
  }

  private freshComposerHost(): FreshComposerPtyHost {
    const { records, screens, agents } = this.deps
    return {
      readiness: this.readinessHost(),
      readForeground: (ptyId, agent) => agents.readLaunchedAgentForeground(ptyId, agent),
      readHold: (ptyId) =>
        readPtyFreshComposerHold(
          records.ptysById.get(ptyId),
          screens.terminalScreens.readLines(ptyId)
        )
    }
  }

  private readinessHost(): WorktreeStartupReadinessHost {
    const { records, ptyHost, output } = this.deps
    return {
      getPtyId: (handle) => records.getLivePtyForHandle(handle)?.pty.ptyId ?? null,
      getForegroundProcess: (ptyId) => ptyHost.ptyController!.getForegroundProcess(ptyId),
      ...(ptyHost.ptyController?.inspectProcess
        ? { inspectProcess: (ptyId: string) => ptyHost.ptyController!.inspectProcess!(ptyId) }
        : {}),
      hasChildProcesses: (ptyId) =>
        ptyHost.ptyController!.hasChildProcesses?.(ptyId) ?? Promise.resolve(false),
      subscribeToData: (ptyId, listener) => output.subscribeToTerminalData(ptyId, listener),
      readRecentOutput: (ptyId) => output.recentPtyOutputs.read(ptyId),
      write: (ptyId, data, inputKind) => ptyHost.ptyController?.write(ptyId, data, inputKind)
    }
  }
}

function createDraftResolutions({ window, records, events, tabs }: StartupPromptsDeps) {
  const draftOwner = new NativeChatLaunchDraftOwner({
    getHandle: (handle) => records.handles.get(handle),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    tabWorkspaceOf: (pty) => records.tabWorkspaceOf(pty),
    paneOf: (pty) => records.paneOfPty(pty)
  })
  return new RuntimeNativeChatDraftResolutions({
    resolveOwner: (handle) => draftOwner.resolve(handle),
    listMobileSnapshots: () => tabs.mobileSessionTabsByWorktree,
    setMobileSnapshot: (worktreeId, snapshot) =>
      tabs.storeMobileSessionSnapshot(worktreeId, snapshot),
    scheduleMobileSnapshot: (worktreeId) => tabs.sessionTabsPublication.schedule(worktreeId),
    notifyResolved: (owner, resolution, event) => {
      window.notifier?.nativeChatLaunchDraftResolved?.(owner.tabId, resolution, owner.worktreeId)
      events.emitClientEvent(event)
    }
  })
}
