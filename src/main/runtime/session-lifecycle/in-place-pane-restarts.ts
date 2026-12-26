import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { personWorkspacePartition } from '#shared/workspace-session/teammate-homes-session-partition'
import { stopAgentPaneWithOptionalCodexAccountPrep } from '../../ipc/pty/host-env/codex-restart-runtime'
import { retireReplacedPaneBinding } from '../../ipc/pty/pane/pane-owner-replacement'
import { SPLIT_PANE_START_TIMEOUT_MS } from '../terminal/launch/terminal-split-wait-timeout'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import { PaneRestartAttempt } from './pane-restart-attempt'
import type { PaneRestartsDeps } from './pane-restarts-contract'
import { TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS } from './projection/automatic-pane-move'
import { paneStartRejected, retainManualResume } from './projection/manual-pane-recovery'
import type { PaneRestartAdmission } from './projection/pane-restart-admission'
import type {
  AgentPaneRestartResult,
  PaneRestartSession
} from './projection/restart-agent-pane-types'
import type { RestartedPaneRows } from './projection/restarted-pane-rows'
import { paneTerminalTab } from './projection/restart-pane-parts'
import { stillCurrentLater } from './projection/restart-still-current'
import { structuredResumeAllowed } from './projection/restart-structured-ownership'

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
      | 'tabs'
      | 'chatHost'
    >,
    private readonly admission: PaneRestartAdmission,
    private readonly paneRows: RestartedPaneRows
  ) {}

  /** The spawn applies whatever account is selected now, and `claudeResumeFolder` moves only the
   *  Claude resume itself elsewhere. The replacement must prove the requested conversation for a
   *  manual move. `stillCurrent` confirms, last before the stop, that the pane still runs `session`
   *  and should move. A null `providerSession` starts the agent afresh. */
  async restart(
    ptyId: string,
    session: PaneRestartSession,
    stillCurrent: () => boolean | Promise<boolean> = () => true,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean = () => true
  ): Promise<AgentPaneRestartResult> {
    const { host, restoredPanes, launches, resume, mobileTerminals, tabs, chatHost } = this.deps
    const manual = session.manualMove
    const inspected = this.admission.inspect(ptyId, !!manual)
    if (!inspected.ok) {
      return inspected
    }
    const { pty, paneRef, key } = inspected
    const attempt = new PaneRestartAttempt(
      this.deps,
      this.admission,
      inspected,
      session,
      beforeStop,
      stillCurrent
    )
    this.admission.restarting.add(key)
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
      // A chat's own resume names its conversation directly, past the terminal input checks.
      if (session.keepLaunchModel && !(await structuredResumeAllowed(command.command, chatHost))) {
        return { ok: false, reason: 'busy' }
      }
      if (!attempt.claimConversation()) {
        return { ok: false, reason: manual ? 'resume_in_progress' : 'busy' }
      }
      if (await attempt.isLiveElsewhere()) {
        return attempt.refuse(manual ? 'shared_session' : 'busy')
      }
      const paneTab = () =>
        paneTerminalTab(
          tabs.mobileSessionTabsByWorktree.get(pty.worktreeId),
          paneRef.tabId,
          paneRef.leafId
        )
      const shownTab = paneTab()
      const wasActive = shownTab?.type === 'terminal' && shownTab.isActive === true
      // Before stillCurrent (the last awaited check) and the stop, whose exit clears the hook rows:
      // a failed replacement still resumes from it.
      const resumeRecord = await resume.sleepResumeRecords
        .capture(pty.worktreeId, new Set([ptyId]))
        .catch(() => null)
      if (manual && !retainManualResume(resumeRecord, pty, attempt.paneKey, session)) {
        return attempt.refuse('resume_conflict')
      }
      const history = await this.restartHistory(ptyId, !!manual)
      if (history.busy) {
        return attempt.refuse(manual ? 'history_unavailable' : 'busy')
      }
      // Asked together, so neither answer waits out the other's await; a conversation
      // started outside Orca holds no claim and may have appeared since the first check.
      attempt.watchNewHolders()
      const [wanted, elsewhere] = await Promise.all([
        stillCurrentLater(stillCurrent),
        attempt.isLiveElsewhere()
      ])
      if (!wanted || elsewhere) {
        return attempt.refuse(
          manual ? (wanted ? 'shared_session' : 'foreground_unverified') : 'busy'
        )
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
        if (!stop.ok) {
          attempt.settleFailure(false)
          return stop.stopped ? await leaveSlept() : attempt.stopRefused(stop.refusal)
        }
        // The saved binding still names the stopped terminal, which the create would try to reattach.
        const released = await retireReplacedPaneBinding(host.store, {
          ptyId,
          pane: { ...paneRef, hostId: personWorkspacePartition(pty.worktreeId) ?? undefined }
        })
        if (!released) {
          // Another terminal or a close took the pane meanwhile: nothing is left to resume.
          return attempt.refuse('create_failed')
        }
        attempt.assertMayCreate()
        // A chat stays a chat: the new terminal keeps the pane's view, as changed during the stop if its tab is left.
        const viewTab = paneTab() ?? shownTab
        const viewMode = viewTab?.type === 'terminal' ? viewTab.viewMode : undefined
        const followup = attempt.followup(stop.keptOldAccount)
        const created = await mobileTerminals.createRuntimeOwnedMobileSessionTerminal(
          pty.worktreeId,
          wasActive,
          undefined,
          {
            ...attempt.createOptions(command, history.historySeed, followup),
            ...(viewMode ? { viewMode } : {})
          }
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
            ...(stop.keptOldAccount && { keptOldAccount: true }),
            ...(followup && { followupAccepted: followup.accepted.promise })
          }
        }
        attempt.settleFailure(attempt.dispatched)
        return await leaveSlept()
      } catch (error) {
        const startedNothing = paneStartRejected(error, !!manual && !attempt.committed)
        attempt.settleFailure(attempt.dispatched && !startedNothing, error)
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
        reason: manual && !manual.stopBegan ? 'preflight_failed' : 'create_failed'
      }
    } finally {
      this.admission.restarting.delete(key)
      attempt.releasePane()
    }
  }

  /** A manual move hears of an unreadable history as a refusal; other restarts fail on it. */
  private restartHistory(
    ptyId: string,
    manual: boolean
  ): ReturnType<PaneRestartsDeps['screens']['captureAgentRestartHistorySeed']> {
    const { screens } = this.deps
    if (!manual) {
      return screens.captureAgentRestartHistorySeed(ptyId)
    }
    return Promise.resolve()
      .then(() => screens.captureAgentRestartHistorySeed(ptyId))
      .catch(() => ({ busy: true as const }))
  }
}

function warnRestartFailed(ptyId: string, error: unknown): void {
  console.warn('[runtime] could not restart an agent pane in place', { ptyId, error })
}
