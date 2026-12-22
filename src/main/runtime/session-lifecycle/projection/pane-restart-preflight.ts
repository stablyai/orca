import { observeWithheldRestartContinue } from '../../orchestration/workers/turn-stops/unconfirmed-worker-start'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { isResumableTuiAgent } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { sleepingRecordsEquivalentIgnoringCaptureTime } from '../../../../shared/agent-session/lifecycle/resume/agent-resume-record-equivalence'
import type {
  WorktreeSleepResumeRecorder,
  WorktreeSleepResumeCapture
} from '../../terminal/stop/worktree-sleep-resume-records'
import { indexedPaneBinding, storedPaneBindingIn } from './stored-pane-binding'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { localAgentHostPlatform } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { OrcaRuntimeWithResumeAgentSessionInWorkspace } from './resume-agent-session-in-workspace'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import type { AgentPaneRestartResult, PaneRestartSession } from './restart-agent-pane-types'

export abstract class OrcaRuntimeWithPaneRestartPreflight extends OrcaRuntimeWithResumeAgentSessionInWorkspace {
  protected readonly agentPaneRestartsByPaneKey = new Set<string>()

  async manualPaneRestartRefusal({
    agent,
    pty,
    paneKey,
    session
  }: AutomaticSwitchTerminalPane): Promise<string | null> {
    const pane = parsePaneKey(paneKey)
    if (!pane || !session || this.paneOfPty(this.ptysById.get(pty.ptyId)).paneKey !== paneKey) {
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
        : this.agentPaneRestartsByPaneKey.has(`${worktreeId}\0${tabId}\0${leafId}`)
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
    return refusal()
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
  protected trackSuccessor(session: PaneRestartSession, paneKey: string, worktreeId: string) {
    let successor: RuntimeTerminalCreate | undefined
    const matches = (id: string) => {
      const pty = this.ptysById.get(id)
      return (
        !!successor &&
        successor.ptyId === id &&
        successor.paneKey === paneKey &&
        !successor.isReattach &&
        successor.agentSessionDisposition !== 'adopted' &&
        pty?.worktreeId === worktreeId &&
        successor.worktreeId === worktreeId &&
        this.paneOfPty(pty).paneKey === paneKey &&
        !successor.agentResumeRefused &&
        !successor.agentResumeUnavailable &&
        successor.launchAgent === session.agent &&
        !!successor.incarnationId &&
        pty?.incarnationId === successor.incarnationId &&
        isLocalLivePty(pty) &&
        !!session.providerSession &&
        agentProviderSessionsEqual(
          session.agent,
          session.providerSession,
          successor.resumeProviderSession
        )
      )
    }
    return {
      ready: Promise.withResolvers<boolean>(),
      note(result: RuntimeTerminalCreate) {
        successor = result
      },
      matches,
      assertCurrent() {
        if (!successor?.ptyId || !matches(successor.ptyId)) {
          throw new Error('pane_restart_wrong_successor')
        }
      }
    }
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
    const record = capture.get(pty.ptyId)?.records.find((row) => row.paneKey === paneKey)
    if (!record) {
      return null
    }
    let previous: typeof record | undefined
    const edit = (action: 'save' | 'clear' | 'restore') =>
      this.inResumeRecordOrder(() =>
        this.commitWorkspaceSessionEdit(host, (layout) => {
          const records = { ...layout.sleepingAgentSessionsByPaneKey }
          const saved = records[paneKey]
          if (action !== 'save') {
            if (
              saved?.capturedAt !== record.capturedAt ||
              !sleepingRecordsEquivalentIgnoringCaptureTime(saved, record)
            ) {
              return null
            }
            delete records[paneKey]
            if (action === 'restore' && previous) {
              records[paneKey] = previous
            }
          } else {
            const pane = parsePaneKey(paneKey)!
            if (
              storedPaneBindingIn(layout, { ...pane, worktreeId: pty.worktreeId }) !== pty.ptyId
            ) {
              return new Error('resume_save_failed')
            }
            previous = saved
            records[paneKey] = record
          }
          return { ...layout, sleepingAgentSessionsByPaneKey: records }
        })
      )
    await edit('save')
    return (verified: boolean) =>
      edit(verified ? 'clear' : 'restore').catch((error) =>
        console.warn('[runtime] could not retire move recovery', error)
      )
  }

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
        return providerSession
          ? this.resolveMobileSessionResumeCommand(workspace, {
              ...session,
              providerSession,
              launchConfig: pty.launchConfig ?? undefined
            })
          : this.resolveMobileSessionTerminalCommand(workspace, { agent: session.agent })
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
// A detached pane can have exact adapter evidence but no hook row left to capture.
export function retainManualResume(
  capture: WorktreeSleepResumeCapture | null,
  pty: RuntimePtyWorktreeRecord,
  paneKey: string,
  { agent, providerSession }: PaneRestartSession
): boolean {
  const entry = capture?.get(pty.ptyId)
  if (
    !entry ||
    entry.retiredPaneKeys.includes(paneKey) ||
    !providerSession ||
    !isResumableTuiAgent(agent)
  ) {
    return false
  }
  const record = entry.records.find((row) => row.paneKey === paneKey)
  if (record) {
    return (
      record.agent === agent &&
      agentProviderSessionsEqual(agent, providerSession, record.providerSession)
    )
  }
  const now = Date.now()
  entry.records.push({
    paneKey,
    worktreeId: pty.worktreeId,
    agent,
    providerSession,
    state: 'done',
    prompt: '',
    capturedAt: now,
    updatedAt: now,
    connectionId: null,
    origin: 'worktree-sleep',
    restoreOnTabOpenOnly: true,
    launchConfig: pty.launchConfig ?? undefined
  })
  return true
}
