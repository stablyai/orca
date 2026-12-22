import { paneStartKey } from '../../terminal/recovery/restored-pane-start'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import { observeWithheldRestartContinue } from '../../orchestration/workers/turn-stops/unconfirmed-worker-start'
import { sleepingRecordsEquivalentIgnoringCaptureTime } from '../../../../shared/agent-session/lifecycle/resume/agent-resume-record-equivalence'
import {
  applyWorktreeSleepResumeRecords,
  type WorktreeSleepResumeRecorder,
  type WorktreeSleepResumeCapture
} from '../../terminal/stop/worktree-sleep-resume-records'
import { indexedPaneBinding, storedPaneBindingIn } from './stored-pane-binding'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { localAgentHostPlatform } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { resolveRecordedFreshAntigravityRestartCommand } from './antigravity-fresh-restart-command'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { OrcaRuntimeWithResumeAgentSessionInWorkspace } from './resume-agent-session-in-workspace'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import type { AgentPaneRestartResult, PaneRestartSession } from './restart-agent-pane-types'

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
    this.forgetStoppedPaneTerminal(worktreeId, tabId, leafId, ptyId)
    return { ok: false, reason: 'create_failed' }
  }

  abstract inResumeRecordOrder<T>(write: () => Promise<T>): Promise<T>

  protected async saveMoveResume(
    capture: WorktreeSleepResumeCapture,
    pty: RuntimePtyWorktreeRecord,
    paneKey: string
  ) {
    const host = this.getWorkspaceSessionHostIdForWorktree(pty.worktreeId)
    const entry = capture.get(pty.ptyId)
    const record = entry?.records.find((row) => isEquivalentPaneKey(row.paneKey, paneKey))
    if (!record) {
      return null
    }
    let previous: typeof record | undefined
    let written = record
    const edit = (action: 'save' | 'live' | 'restore') =>
      this.inResumeRecordOrder(() =>
        this.commitWorkspaceSessionEdit(host, (layout) => {
          const records = { ...layout.sleepingAgentSessionsByPaneKey }
          const aliases = Object.keys(records).filter((key) => isEquivalentPaneKey(key, paneKey))
          if (aliases.length > 1) {
            return new Error('resume_conflict')
          }
          const key = aliases[0] ?? paneKey
          const saved = records[key]
          if (action !== 'save') {
            if (
              saved?.capturedAt !== written.capturedAt ||
              !sleepingRecordsEquivalentIgnoringCaptureTime(saved, {
                ...written,
                paneKey: saved.paneKey,
                tabId: saved.tabId
              })
            ) {
              return null
            }
            if (action === 'live') {
              records[key] = { ...saved, origin: 'live' }
            } else {
              delete records[key]
              if (previous) {
                records[key] = { ...previous, paneKey: key, tabId: parsePaneKey(key)?.tabId }
              }
            }
          } else {
            const pane = parsePaneKey(paneKey)!
            if (
              storedPaneBindingIn(layout, { ...pane, worktreeId: pty.worktreeId }) !== pty.ptyId
            ) {
              return new Error('resume_save_failed')
            }
            previous = saved
            if (saved && key !== paneKey) {
              delete records[key]
              records[paneKey] = { ...saved, paneKey, tabId: pane.tabId }
            }
            const one = new Map([[pty.ptyId, { ...entry, records: [record], retiredPaneKeys: [] }]])
            const next = applyWorktreeSleepResumeRecords(
              { ...layout, sleepingAgentSessionsByPaneKey: records },
              one,
              [pty.ptyId]
            )
            const updated = next?.sleepingAgentSessionsByPaneKey?.[paneKey]
            if (!updated) {
              return new Error('resume_save_failed')
            }
            written = updated
            return next
          }
          return { ...layout, sleepingAgentSessionsByPaneKey: records }
        })
      )
    await edit('save')
    return (verified: boolean) =>
      edit(verified ? 'live' : 'restore').catch((error) =>
        console.warn('[runtime] could not retire move recovery', error)
      )
  }

  protected async resolvePaneRestart(
    pty: RuntimePtyWorktreeRecord,
    session: PaneRestartSession,
    exact = !!session.manualMove,
    verifyCodexProfile = false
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
      .then(async (workspace) => {
        if (exact && workspace.connectionId) {
          return null
        }
        const launch = providerSession
          ? this.resolveMobileSessionResumeCommand(workspace, {
              ...session,
              providerSession,
              launchConfig: pty.launchConfig ?? undefined
            })
          : ((this.store &&
              resolveRecordedFreshAntigravityRestartCommand(
                pty,
                session,
                this.store.getSettings().disabledTuiAgents,
                () => this.resolveAgentLaunchRuntime(workspace, session.agent)
              )) ??
              (await this.resolveMobileSessionTerminalCommand(workspace, {
                agent: session.agent
              })))
        if (verifyCodexProfile && launch?.launchAgent === 'codex') {
          await this.ptyController?.verifyCodexRestartProfile?.({
            workspace,
            pty,
            tabId: this.paneOfPty(pty).tabId ?? '',
            launch,
            session
          })
        }
        return launch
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
