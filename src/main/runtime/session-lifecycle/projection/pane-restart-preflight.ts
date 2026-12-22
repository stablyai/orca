import { paneStartKey } from '../../terminal/recovery/restored-pane-start'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import { observeWithheldRestartContinue } from '../../orchestration/workers/turn-stops/unconfirmed-worker-start'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import { indexedPaneBinding } from './stored-pane-binding'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { localAgentHostPlatform } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { OrcaRuntimeWithResumeAgentSessionInWorkspace } from './resume-agent-session-in-workspace'
import type { PaneRestartSession } from './restart-agent-pane-types'
import { paneRestartLaunchConfig } from '../../../../shared/agent-session/lifecycle/resume/sleeping-agent-launch-config'

export abstract class OrcaRuntimeWithPaneRestartPreflight extends OrcaRuntimeWithResumeAgentSessionInWorkspace {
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
    const busy = await this.isProviderSessionLiveInAnotherPane(
      resumed,
      paneKey,
      undefined,
      listing
    ).catch(() => true)
    return refusal() ?? (busy ? 'busy' : null)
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

  protected async resolvePaneRestart(
    pty: RuntimePtyWorktreeRecord,
    session: PaneRestartSession,
    exact = false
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
        return providerSession
          ? this.resolveMobileSessionResumeCommand(workspace, {
              ...session,
              providerSession,
              launchConfig: paneRestartLaunchConfig(session, pty)
            })
          : this.resolveMobileSessionTerminalCommand(workspace, {
              agent: session.agent,
              // A chat's own Start new keeps its recorded command, arguments and env, as the window's does.
              ...(session.keepLaunchModel
                ? { recordedLaunch: paneRestartLaunchConfig(session, pty) }
                : {})
            })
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
