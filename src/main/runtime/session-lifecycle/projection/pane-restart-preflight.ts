import { paneStartKey } from '../../terminal/recovery/restored-pane-start'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import { observeWithheldRestartContinue } from '../../orchestration/workers/turn-stops/unconfirmed-worker-start'
import type {
  WorktreeSleepResumeRecorder,
  WorktreeSleepResumeCapture
} from '../../terminal/stop/worktree-sleep-resume-records'
import { indexedPaneBinding } from './stored-pane-binding'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { localAgentHostPlatform } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { resolveRecordedFreshAntigravityRestartCommand } from './antigravity-fresh-restart-command'
import { movedConversationLaunchConfig } from './manual-pane-recovery'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { WorkspaceAgentSessionResume } from './resume-agent-session-in-workspace'
import { OrcaRuntimeWithMobileSessionTabActivation } from './mobile-session-tab-activation'
import { PaneMoveResumeRecords } from './pane-move-resume-record'
import { withoutStoppedTerminal } from './stopped-pane-terminal'
import { replacedPaneBindingState } from '../../../persistence/loading-store/terminal-bindings/replaced-pane-binding'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { OrcaRuntimeWithCreateRuntimeOwnedMobileSessionTerminal as OwnedMobileTerminalCreate } from '../../terminal/launch/mobile-terminal-owned-create'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import type { AgentPaneRestartResult, PaneRestartSession } from './restart-agent-pane-types'

export abstract class OrcaRuntimeWithPaneRestartPreflight extends OrcaRuntimeWithMobileSessionTabActivation {
  protected abstract createRuntimeOwnedMobileSessionTerminal(
    ...args: Parameters<OwnedMobileTerminalCreate['createRuntimeOwnedMobileSessionTerminal']>
  ): ReturnType<OwnedMobileTerminalCreate['createRuntimeOwnedMobileSessionTerminal']>

  private readonly workspaceAgentSessionResume = new WorkspaceAgentSessionResume({
    claims: this.agentSessionResumeClaims,
    resolveLaunchScope: (selector) =>
      this.resolveTerminalWorkspaceLaunchScope(selector, undefined, { wslUserAct: true }),
    isLiveInAnotherPane: (session, paneKey) =>
      this.providerSessionHolders.isLiveInAnotherPane(session, paneKey),
    getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    isPaneOwnedRecord: (record) => this.paneOwnedResume.ownsRecord(record),
    resolveResumeCommand: (workspace, record) =>
      this.resolveMobileSessionResumeCommand(workspace, record),
    claimSleepRecord: (worktreeId, record) =>
      this.paneOwnedResume.claimSleepRecord(worktreeId, record),
    createTerminal: (worktreeId, launch) => {
      // Seed saved tabs before create publishes onto the workspace snapshot.
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
      return this.createRuntimeOwnedMobileSessionTerminal(worktreeId, false, undefined, launch)
    }
  })

  protected readonly paneMoveResumeRecords = new PaneMoveResumeRecords({
    getSessionHostId: (worktreeId) => this.getWorkspaceSessionHostIdForWorktree(worktreeId),
    inResumeRecordOrder: (write) => this.inResumeRecordOrder(write),
    commitSessionEdit: (hostId, edit) => this.commitWorkspaceSessionEdit(hostId, edit)
  })

  resumeAgentSessionInWorkspace(
    ...args: Parameters<WorkspaceAgentSessionResume['resume']>
  ): ReturnType<WorkspaceAgentSessionResume['resume']> {
    return this.workspaceAgentSessionResume.resume(...args)
  }

  protected restartRefusalBeforeStop(
    pty: RuntimePtyWorktreeRecord
  ): 'viewer_cannot_follow' | 'saved_layout_differs' | null {
    if (!this.terminalViewSubscribers.everyRemoteViewFollowsHostRespawn(pty.ptyId)) {
      return 'viewer_cannot_follow'
    }
    const recorded = this.paneOfPty(pty)
    const leafId = parsePaneKey(recorded.paneKey ?? '')?.leafId
    const saved = this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
    const taken =
      saved !== undefined &&
      recorded.tabId !== null &&
      leafId !== undefined &&
      replacedPaneBindingState(saved, {
        worktreeId: pty.worktreeId,
        tabId: recorded.tabId,
        leafId,
        ptyId: pty.ptyId
      }) === 'taken'
    return taken ? 'saved_layout_differs' : null
  }

  protected abstract captureAgentRestartHistorySeed(
    ptyId: string
  ): Promise<{ busy: true } | { busy: false; historySeed?: PtyHistorySeed }>

  protected restartHistory(ptyId: string, manual: boolean) {
    if (!manual) {
      return this.captureAgentRestartHistorySeed(ptyId)
    }
    return Promise.resolve()
      .then(() => this.captureAgentRestartHistorySeed(ptyId))
      .catch(() => ({ busy: true as const }))
  }

  protected readonly agentPaneRestartsByPaneKey = new Set<string>()

  protected inspectPaneRestart(ptyId: string, manual: boolean) {
    const pty = this.ptysById.get(ptyId)
    const recorded = this.paneOfPty(pty)
    const pane = parsePaneKey(recorded.paneKey ?? '')
    const tabId = recorded.tabId
    if (
      !pty?.connected ||
      pty.connectionId !== null ||
      isRemoteRuntimePtyId(ptyId) ||
      !pane ||
      !tabId
    ) {
      return { ok: false, reason: 'not_local' } as const
    }
    if (!this.terminalViewSubscribers.everyRemoteViewFollowsHostRespawn(ptyId)) {
      return { ok: false, reason: 'viewer_cannot_follow' } as const
    }
    const { leafId } = pane
    const paneRef = { worktreeId: pty.worktreeId, tabId, leafId }
    const key = paneStartKey(paneRef)
    const ptyController = this.ptyController
    if (!ptyController?.stopAndWait) {
      return { ok: false, reason: manual ? 'restart_unavailable' : 'busy' } as const
    }
    if (this.agentPaneRestartsByPaneKey.has(key)) {
      return { ok: false, reason: manual ? 'restart_in_progress' : 'busy' } as const
    }
    return { ok: true, pty, paneRef, key, ptyController } as const
  }

  async manualPaneRestartRefusal(
    { agent, pty, paneKey, session }: AutomaticSwitchTerminalPane,
    listing?: object
  ): Promise<string | null> {
    const incarnationId = pty.incarnationId ?? null
    const pane = parsePaneKey(paneKey)
    if (!pane || !session) {
      return 'not_local'
    }
    if (
      !this.ptyController?.stopAndWait ||
      (agent === 'codex' && !this.ptyController.prepareCodexAccountRestart)
    ) {
      return 'restart_unavailable'
    }
    const { tabId, leafId } = pane
    const { worktreeId } = pty
    const resumed = { agent, providerSession: session }
    const refusal = () => {
      const live = this.ptysById.get(pty.ptyId)
      const recorded = this.paneOfPty(live)
      if (
        !isLocalLivePty(live) ||
        (live.incarnationId ?? null) !== incarnationId ||
        isRemoteRuntimePtyId(pty.ptyId) ||
        !recorded.tabId ||
        recorded.paneKey !== paneKey
      ) {
        return 'not_local'
      }
      if (!this.terminalViewSubscribers.everyRemoteViewFollowsHostRespawn(pty.ptyId)) {
        return 'viewer_cannot_follow'
      }
      const ref = { worktreeId, tabId, leafId }
      const local = this.store?.getWorkspaceSession?.('local')
      const localBinding = local?.terminalLayoutsByTabId?.[tabId]?.ptyIdsByLeafId?.[leafId]
      return (localBinding && indexedPaneBinding(ref, local) !== pty.ptyId) ||
        indexedPaneBinding(ref, this.getWorkspaceSessionForWorktree(worktreeId), this.store) !==
          pty.ptyId
        ? 'saved_layout_differs'
        : this.agentPaneRestartsByPaneKey.has(paneStartKey(ref))
          ? 'restart_in_progress'
          : this.agentSessionResumeClaims.isHeld(resumed)
            ? 'resume_in_progress'
            : null
    }
    const rejected = refusal()
    if (rejected) {
      return rejected
    }
    if (!(await this.resolvePaneRestart(pty, resumed, true))) {
      return 'no_resume_command'
    }
    const busy = await this.providerSessionHolders
      .isLiveInAnotherPane(resumed, paneKey, undefined, listing)
      .catch(() => true)
    return refusal() ?? (busy ? 'busy' : null)
  }

  ptyStillLive(ptyId: string, incarnation: string | null | undefined) {
    const old = this.ptysById.get(ptyId)
    return !!old?.connected && old.incarnationId === incarnation
  }

  reportMoveContinuation(dispatchId: string, submitted: boolean) {
    const db = this.getExistingOrchestrationDb()
    if (db) {
      const detail = submitted
        ? 'Enter was sent, but no turn was observed.'
        : 'Orca could not submit the continuation.'
      observeWithheldRestartContinue(
        db,
        dispatchId,
        { evidence: { continuePrompt: true, lines: [detail] } },
        this.workerTurnStopReportDeps
      )
    }
  }

  protected abstract readonly sleepResumeRecords: WorktreeSleepResumeRecorder

  protected paneWasActive(worktreeId: string, tabId: string, leafId: string) {
    return (
      this.mobileSessionTabsByWorktree
        .get(worktreeId)
        ?.tabs.some(
          (t) =>
            t.type === 'terminal' && t.parentTabId === tabId && t.leafId === leafId && t.isActive
        ) === true
    )
  }

  // Left as a slept pane is: its next view starts it afresh and resumes the conversation.
  protected async failedPaneStart(
    paneRef: { worktreeId: string; tabId: string; leafId: string },
    ptyId: string,
    resumeRecord: WorktreeSleepResumeCapture | null
  ): Promise<AgentPaneRestartResult> {
    const { worktreeId, tabId, leafId } = paneRef
    // A closed tab or a successor terminal owns the pane now: its saved state stays theirs.
    const bound = this.storedPaneBinding(paneRef)
    if (bound === null || (bound !== undefined && bound !== ptyId)) {
      return { ok: false, reason: 'create_failed' }
    }
    if (resumeRecord) {
      await this.sleepResumeRecords.persist(worktreeId, resumeRecord, [ptyId])
    }
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    const next = snapshot && withoutStoppedTerminal(snapshot, tabId, leafId, ptyId)
    if (next) {
      this.storeMobileSessionSnapshot(worktreeId, next)
      this.scheduleMobileSessionTabsChanged(worktreeId)
    }
    return { ok: false, reason: 'create_failed' }
  }

  abstract inResumeRecordOrder<T>(write: () => Promise<T>): Promise<T>

  protected async resolvePaneRestart(
    pty: RuntimePtyWorktreeRecord,
    session: PaneRestartSession,
    exact = !!session.manualMove
  ) {
    const { providerSession } = session
    if (exact && !providerSession) {
      return null
    }
    return this.resolveTerminalWorkspaceLaunchScope(
      `id:${physicalWorkspaceOf(pty.worktreeId)}`,
      undefined,
      exact ? { readOnly: true } : undefined
    )
      .then((workspace) => {
        if (exact && workspace.connectionId) {
          return null
        }
        const paneKey = this.paneOfPty(pty).paneKey ?? ''
        return providerSession
          ? this.resolveMobileSessionResumeCommand(workspace, {
              ...session,
              providerSession,
              launchConfig: movedConversationLaunchConfig(
                pty,
                { agent: session.agent, providerSession },
                this.getAgentProviderSessionRowsForPaneFn?.(paneKey),
                this.getWorkspaceSessionForWorktree(pty.worktreeId)
                  ?.sleepingAgentSessionsByPaneKey?.[paneKey]
              )
            })
          : ((this.store &&
              resolveRecordedFreshAntigravityRestartCommand(
                pty,
                session,
                this.store.getSettings().disabledTuiAgents,
                () => this.resolveAgentLaunchRuntime(workspace, session.agent)
              )) ??
              this.resolveMobileSessionTerminalCommand(workspace, { agent: session.agent }))
      })
      .then((resume) => {
        if (exact && resume) {
          const runtime = resume.launchRuntime
          if (
            !resume.command ||
            (runtime &&
              localAgentHostPlatform(runtime.platform, runtime.pty.shellOverride) !==
                process.platform)
          ) {
            return null
          }
        }
        return resume
      })
      .catch(() => null)
  }
}
