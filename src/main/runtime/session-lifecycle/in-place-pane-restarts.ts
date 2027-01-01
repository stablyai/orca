import type { TerminalHoldReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { personWorkspacePartition } from '#shared/workspace-session/teammate-homes-session-partition'
import { stopAgentPaneWithOptionalCodexAccountPrep } from '../../pty/host-env/codex-restart-runtime'
import { retireReplacedPaneBinding } from '../../ipc/pty/pane/pane-owner-replacement'
import { isPromptEditorOpen } from '../../providers/foreground/prompt-editor'
import { readLocalPtyRootPid } from '../terminal/wait/launched-agent-foreground'
import { SPLIT_PANE_START_TIMEOUT_MS } from '../terminal/launch/terminal-split-wait-timeout'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import { PaneRestartAttempt } from './pane-restart-attempt'
import type { PaneRestartsDeps } from './pane-restarts-contract'
import { manualAccountMovesEnabled } from '../agent-session/launch/structured-agent-account-route'
import { TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS } from './projection/automatic-pane-move'
import { paneStartRejected, retainManualResume } from './projection/manual-pane-recovery'
import type { PaneRestartAdmission } from './projection/pane-restart-admission'
import type {
  AgentPaneRestartResult,
  PaneRestartSession
} from './projection/restart-agent-pane-types'
import type { RestartedPaneRows } from './projection/restarted-pane-rows'

/** Replaces a pane's terminal with one that continues its conversation. */
export class InPlacePaneRestarts {
  constructor(
    private readonly deps: Pick<
      PaneRestartsDeps,
      | 'host'
      | 'records'
      | 'ptyHost'
      | 'screens'
      | 'restoredPanes'
      | 'launches'
      | 'resume'
      | 'mobileTerminals'
      | 'recovery'
    >,
    private readonly admission: PaneRestartAdmission,
    private readonly paneRows: RestartedPaneRows
  ) {}

  /** The spawn applies whatever account is selected now, and `claudeResumeFolder` moves only the
   *  Claude resume itself elsewhere. The replacement must prove the requested conversation for a
   *  manual move. `stillCurrent` confirms, last before the stop, that the pane still runs `session`
   *  and should move. A null `providerSession` starts the agent afresh. */
  async restart(
    inspected: Extract<ReturnType<PaneRestartAdmission['inspect']>, { ok: true }>,
    session: PaneRestartSession,
    stillCurrent: () => boolean | Promise<boolean> = () => true,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean = () => true
  ): Promise<AgentPaneRestartResult> {
    const { host, restoredPanes, launches, resume, mobileTerminals } = this.deps
    const manual = session.manualMove
    const { pty, paneRef } = inspected
    const { ptyId } = pty
    const attempt = new PaneRestartAttempt(
      this.deps,
      this.admission,
      inspected,
      session,
      beforeStop
    )
    let restorable = false
    try {
      const starter = restoredPanes.paneStarter()
      const opening = starter.pending(paneRef)
      const waitMs = session.alreadyAtRest
        ? TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
        : SPLIT_PANE_START_TIMEOUT_MS
      if (opening && (await withTimeout(opening, waitMs, null))?.id !== ptyId) {
        return { ok: false, reason: 'busy' }
      }
      attempt.captureProcess()
      // Resolved before the stop, so nothing after it can leave the pane without its agent.
      const command = await launches.paneRestartCommands.resolve(pty, session)
      if (!command) {
        return { ok: false, reason: 'no_resume_command' }
      }
      if (!attempt.claimConversation()) {
        noteHold(session, 'shared_session')
        return { ok: false, reason: manual ? 'resume_in_progress' : 'busy' }
      }
      if (await attempt.isLiveElsewhere()) {
        noteHold(session, 'shared_session')
        return attempt.refuse(manual ? 'shared_session' : 'busy')
      }
      const wasActive = this.paneRows.wasActive(pty.worktreeId, paneRef.tabId, paneRef.leafId)
      // Before stillCurrent (the last awaited check) and the stop, whose exit clears the hook rows:
      // a failed replacement still resumes from it.
      const resumeRecord = await resume.sleepResumeRecords
        .capture(pty.worktreeId, new Set([ptyId]))
        .catch(() => null)
      restorable =
        !!(manual || (session.sameAccount && manualAccountMovesEnabled(session.agent))) &&
        retainManualResume(resumeRecord, pty, attempt.paneKey, session)
      if (manual && !restorable) {
        return attempt.refuse('resume_conflict')
      }
      const history = await this.restartHistory(ptyId, session)
      if (history.busy) {
        noteHold(session, 'history_timeout')
        return attempt.refuse(manual ? 'history_unavailable' : 'busy')
      }
      const isCurrent = await Promise.resolve()
        .then(stillCurrent)
        .catch(() => {
          noteHold(session, 'move_error')
          return false
        })
      if (!isCurrent) {
        return attempt.refuse(manual ? 'foreground_unverified' : 'busy')
      }
      const rootPid = session.promptEditorChecked
        ? undefined
        : await readLocalPtyRootPid(this.deps.ptyHost.ptyController, ptyId).catch(() => undefined)
      if (rootPid && (await isPromptEditorOpen(rootPid))) {
        return attempt.refuse('unsent_input')
      }
      // A conversation started outside Orca holds no claim; it may have appeared during that await.
      if (await attempt.isLiveElsewhere()) {
        noteHold(session, 'shared_session')
        return attempt.refuse(manual ? 'shared_session' : 'busy')
      }
      const finishSave =
        manual && resumeRecord
          ? await resume.paneMoveResumeRecords
              .save(resumeRecord, pty, attempt.paneKey)
              .catch(() => null)
          : undefined
      if (finishSave === null) {
        return attempt.refuse('resume_save_failed')
      }
      if (manual) {
        attempt.followSuccessor()
      }
      const leaveSlept = () =>
        this.paneRows.leaveSlept(paneRef, ptyId, manual ? null : resumeRecord)
      let releaseRestart: (() => void) | undefined
      try {
        const stop = await stopAgentPaneWithOptionalCodexAccountPrep(
          attempt.stopRequest(command, starter)
        )
        releaseRestart = stop.release
        attempt.stopped = stop.stopped
        restorable &&= stop.ok && !stop.keptOldAccount
        if (stop.stopped) {
          restoredPanes.forgetRestoredPaneStart(ptyId)
        }
        if (!stop.ok) {
          attempt.settleFailure(false)
          return stop.stopped ? await leaveSlept() : attempt.stopRefused(stop.refusal)
        }
        updatePreparedTranscriptPath(resumeRecord, ptyId, session, stop.transcriptPath)
        // The saved binding still names the stopped terminal, which the create would try to reattach.
        const released = await retireReplacedPaneBinding(host.store, {
          ptyId,
          pane: { ...paneRef, hostId: personWorkspacePartition(pty.worktreeId) ?? undefined }
        })
        if (!released) {
          // Another terminal or a close took the pane meanwhile: nothing is left to resume.
          return attempt.refuse(session.onHold ? 'superseded' : 'create_failed')
        }
        attempt.assertMayCreate()
        const followup = attempt.followup(stop.keptOldAccount)
        const created = await mobileTerminals.createRuntimeOwnedMobileSessionTerminal(
          pty.worktreeId,
          wasActive,
          undefined,
          attempt.createOptions(command, history.historySeed, followup)
        )
        const { status, ptyId: newPtyId } = created.tab
        if (newPtyId && attempt.isRunning(newPtyId) && status === 'ready') {
          if (attempt.successor && !attempt.successor.matches(newPtyId)) {
            return attempt.refuse('wrong_successor')
          }
          attempt.replacement = newPtyId
          await finishSave?.(true)
          return {
            ok: true,
            ptyId: newPtyId,
            created: attempt.created(),
            ...(stop.keptOldAccount && { keptOldAccount: true }),
            ...(history.withoutScreen && { withoutScreen: true }),
            ...(followup && { followupAccepted: followup.accepted.promise })
          }
        }
        attempt.settleFailure(attempt.dispatched)
        return await leaveSlept()
      } catch (error) {
        attempt.dispatched &&= !paneStartRejected(error, !!manual && !attempt.committed)
        attempt.settleFailure(attempt.dispatched, error)
        warnRestartFailed(ptyId, error)
        if (manual && !manual.stopBegan) {
          return attempt.refuse('preflight_failed')
        }
        return attempt.stopped ? await leaveSlept() : { ok: false, reason: 'stop_failed' }
      } finally {
        try {
          if (attempt.leftOldAgentRunning()) {
            await finishSave?.(false)
          }
          attempt.finishWorker()
        } finally {
          attempt.announceSuccessor()
          releaseRestart?.()
        }
      }
    } catch (error) {
      attempt.settleFailure(attempt.dispatched, error)
      warnRestartFailed(ptyId, error)
      return {
        ok: false,
        reason:
          (manual && !manual.stopBegan) || (session.onHold && !attempt.stopped)
            ? 'preflight_failed'
            : 'create_failed'
      }
    } finally {
      attempt.releasePane()
      if (attempt.shouldReopen(restorable)) {
        const reopened = restoredPanes.ensureRestoredPaneStarted(paneRef).catch(() => {
          // A failed background start must leave the next ordinary open free to retry.
          this.deps.records.paneStarts.showRestored(attempt.paneKey, 'clear')
          return null
        })
        await withTimeout(reopened, SPLIT_PANE_START_TIMEOUT_MS, null)
      }
    }
  }

  /** Manual moves and non-Windows pressed restarts turn a thrown history read into busy; the latter go on without a saved screen. */
  private async restartHistory(
    ptyId: string,
    session: PaneRestartSession
  ): Promise<
    | { busy: true }
    | {
        busy: false
        historySeed?: Parameters<PaneRestartAttempt['createOptions']>[1]
        withoutScreen: boolean
      }
  > {
    const allowMissingScreen = Boolean(session.pinDestination && process.platform !== 'win32')
    const { screens } = this.deps
    const captured =
      session.manualMove || allowMissingScreen
        ? await Promise.resolve()
            .then(() => screens.captureAgentRestartHistorySeed(ptyId))
            .catch(() => ({ busy: true as const }))
        : await screens.captureAgentRestartHistorySeed(ptyId)
    if (captured.busy) {
      return allowMissingScreen ? { busy: false, withoutScreen: true } : { busy: true }
    }
    return { busy: false, historySeed: captured.historySeed, withoutScreen: false }
  }
}

function updatePreparedTranscriptPath(
  resumeRecord: Awaited<
    ReturnType<PaneRestartsDeps['resume']['sleepResumeRecords']['capture']>
  > | null,
  ptyId: string,
  session: PaneRestartSession,
  transcriptPath: string | undefined
): void {
  if (!transcriptPath) {
    return
  }
  for (const record of resumeRecord?.get(ptyId)?.records ?? []) {
    if (
      record.agent === session.agent &&
      record.providerSession.id === session.providerSession?.id
    ) {
      record.providerSession = { ...record.providerSession, transcriptPath }
    }
  }
}

function noteHold(session: PaneRestartSession, reason: TerminalHoldReason): void {
  session.onHold?.(reason)
}

function warnRestartFailed(ptyId: string, error: unknown): void {
  console.warn('[runtime] could not restart an agent pane in place', { ptyId, error })
}
