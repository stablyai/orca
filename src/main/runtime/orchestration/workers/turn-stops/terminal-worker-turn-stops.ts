import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import { agentVerdictDisplayMark } from '../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  hookRowAgentPhase,
  hookRowTransition
} from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import type { RuntimeTerminalRead } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  TerminalAgentTurnNews,
  type TerminalAgentTurnNewsItem
} from '../../../push/notifications/terminal-agent-turn-news'
import { readCoordinatorMailSnapshot } from '../../db/messages/dispatch-read-mail'
import { redactWorkerTerminalView } from '../../terminal-authority/views/worker-terminal-redaction'
import {
  failedLeadTurnFence,
  workerTurnStopDispatchId,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { observeWorker, type WorkerRest } from './worker-presence-report'
import { firstWithin } from '../approvals/first-within'
import { showsAntigravityPermissionPrompt } from '../../../terminal/wait/antigravity-permission-prompt'
import { showsClaudeDialog } from '../../../terminal/wait/claude-open-dialog-hold'
import type { WorkerApprovalPayload } from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import {
  agentBackgroundWait,
  agentLeadTurnFailedUnderChildWork
} from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import { WorkerBackgroundWaits } from './worker-background-waits'
import {
  readWorkerPresence,
  readWorkingTurnAfterSequence
} from '../../db/worker-presence/worker-presence-store'
import { reportedFailedLeadFence } from './reported-failed-lead-fence'
import { resolveTerminalWorkerDispatch } from './terminal-worker-dispatch'
import { terminalRequestError, type TerminalAdapterLimitMatch } from './terminal-request-error'
import * as limits from '../../../terminal/recovery/claude-terminal-limit'
import { terminalRowTurnEndedAt } from '../../../terminal/recovery/terminal-outcome-tracking'
import type { TerminalLimitSwitchOutcome } from '../../../terminal/recovery/terminal-usage-limit'
export { resolveTerminalWorkerDispatch }

export type TerminalWorkerTurnStopsDeps = WorkerTurnStopReportDeps & {
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  awaitLimitSwitch?: (
    paneKey: string,
    stateStartedAt: number
  ) => Promise<TerminalLimitSwitchOutcome> | null
  classifyLimit?: (row: AgentStatusIpcPayload, now: number) => TerminalAdapterLimitMatch | null
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  getHandle: (paneKey: string) => string | null
  getProcessIncarnation: (handle: string) => string | null
  readScreen: (handle: string) => Promise<RuntimeTerminalRead>
  /** The pane's open approval Orca can answer. */
  takeOpenApproval: (paneKey: string, dispatchId: string) => Promise<WorkerApprovalPayload | null>
  /** Called only once the approval's escalation went out. */
  markApprovalReported: (approvalId: string) => void
}

/** Report a terminal worker whose turn ended (or stopped at a prompt) while its Dispatch is open. */
type PreparedStop = TerminalAgentTurnNewsItem & {
  dispatchId: string | null
  incarnation: string | null
  mailTaken?: number
  latestCoordinatorSequence?: number
  turnStartedAfterSequence?: number
}

export class TerminalWorkerTurnStops {
  private readonly news: TerminalAgentTurnNews<PreparedStop>
  /** Turns held open only by their own background tasks, terminal or chat: rests of their own. */
  readonly backgroundWaits: WorkerBackgroundWaits

  constructor(private readonly deps: TerminalWorkerTurnStopsDeps) {
    this.backgroundWaits = new WorkerBackgroundWaits({
      ...deps,
      reportLimitedTurn: (row, { target, from }) => {
        const pending = deps.awaitLimitSwitch?.(row.paneKey, terminalRowTurnEndedAt(row))
        if (!pending) {
          return
        }
        return this.report(
          {
            paneKey: row.paneKey,
            worktreeId: row.worktreeId ?? '',
            row,
            dispatchId: workerTurnStopDispatchId(target),
            incarnation: this.incarnationOf(from)
          },
          row,
          'live',
          pending
        )
      }
    })
    this.news = new TerminalAgentTurnNews({
      readHookRow: deps.readHookRow,
      // The Dispatch the stop belongs to is the one active when the stop was seen.
      prepare: (news) => {
        const resolved = this.resolve(news.paneKey)
        const dispatchId = resolved && workerTurnStopDispatchId(resolved.target)
        const turnStartedAfterSequence =
          resolved && dispatchId ? readWorkingTurnAfterSequence(resolved.db, dispatchId) : undefined
        return {
          ...news,
          dispatchId,
          incarnation: this.incarnationOf(resolved?.handle),
          ...(resolved && dispatchId ? readCoordinatorMailSnapshot(resolved.db, dispatchId) : {}),
          ...(turnStartedAfterSequence !== undefined ? { turnStartedAfterSequence } : {})
        }
      },
      deliver: (stop, row) => void this.report(stop, row),
      stopped: ({ paneKey }) => this.endStoppedTurn(paneKey),
      setTimer: deps.setTimer,
      // A lead waiting on its own children is not stopped; their all-clear is.
      allClearOnly: true
    })
  }

  observe(change: AgentPaneChange): void {
    const limit = limits.observedClaudeLimit(change)
    if (limit) {
      void this.reportRest(change.paneKey, limit, false)
    }
    this.news.observe(change)
    this.backgroundWaits.observe(change)
    // A turn starting is the worker's own news: once per edge, not per hook post.
    const working =
      change.kind === 'moved'
        ? change.to === 'working'
        : change.kind === 'seeded' && change.phase === 'working'
    const row = working ? this.deps.readHookRow(change.paneKey) : null
    // A turn held open only by its background tasks, or failed under them, is a rest those waits record.
    if (
      working &&
      !row?.structuredHost &&
      !(row && (agentBackgroundWait(row) || agentLeadTurnFailedUnderChildWork(row)))
    ) {
      const resolved = this.resolve(change.paneKey)
      if (resolved) {
        observeWorker(resolved.db, resolved.target, { presence: 'working' }, this.deps)
      }
    }
  }

  /** A user's stop records no rest, so a turn still stored as working gets the next watermark here. */
  private endStoppedTurn(paneKey: string): void {
    const resolved = this.resolve(paneKey)
    if (!resolved) {
      return
    }
    const { db, target } = resolved
    if (readWorkerPresence(db, workerTurnStopDispatchId(target))?.presence === 'working') {
      observeWorker(db, target, { presence: 'working', newTurn: true }, this.deps)
    }
  }

  /** A pane restored at rest: its stop came while Orca was down, so no live edge announced it. A turn
   *  its user stopped, or a session boundary, is no news here either, as it is live. */
  async reportRestingPane(paneKey: string, skipLimitSwitch = false): Promise<void> {
    const row = this.deps.readHookRow(paneKey)
    const failed = this.backgroundWaits.reportFailedLeadTurn(paneKey, row)
    if (failed) {
      await failed
      return
    }
    if (row && hookRowTransition('working', hookRowAgentPhase(row), row) !== null) {
      await this.reportRest(paneKey, row, skipLimitSwitch)
    }
  }

  async reportFailedContinuation(row: AgentStatusIpcPayload, previous: DispatchContextRow) {
    await this.reportRest(row.paneKey, row, true, previous)
  }

  private async reportRest(
    paneKey: string,
    row: AgentStatusIpcPayload,
    skipLimitSwitch: boolean,
    previous?: DispatchContextRow
  ) {
    const resolved = this.resolve(paneKey)
    if (!resolved) {
      return
    }
    const dispatchId = workerTurnStopDispatchId(resolved.target)
    // A replacement's incarnation distinguishes its rest from the already reported limit.
    const incarnation = this.incarnationOf(resolved.handle)
    if (previous) {
      const dispatch = resolved.target.kind === 'local' && resolved.target.dispatch
      if (
        !dispatch ||
        dispatchId !== previous.id ||
        dispatch.consumer_generation !== previous.consumer_generation + 1 ||
        dispatch.process_incarnation !== incarnation ||
        dispatch.capability_revoked_at ||
        resolved.db.workerStops.isWorkerStopRequested(dispatchId)
      ) {
        return
      }
    }
    await this.report(
      {
        paneKey,
        worktreeId: row.worktreeId ?? '',
        row,
        dispatchId,
        incarnation,
        ...readCoordinatorMailSnapshot(resolved.db, dispatchId)
      },
      row,
      previous ? 'rebound' : skipLimitSwitch ? 'rest' : 'live'
    )
  }

  /** `latest` is the stop's row at delivery, holding a reply read from the transcript since. */
  private async report(
    stop: PreparedStop,
    latest: AgentStatusIpcPayload,
    source: 'live' | 'rest' | 'rebound' = 'live',
    heldSwitch?: Promise<TerminalLimitSwitchOutcome>
  ) {
    const { incarnation } = stop
    if (!incarnation) {
      return
    }
    const stamp = heldSwitch ? terminalRowTurnEndedAt(stop.row) : limits.workerStopStamp(stop.row)
    const pendingSwitch =
      heldSwitch ?? (source !== 'live' ? null : this.deps.awaitLimitSwitch?.(stop.paneKey, stamp))
    const switchOutcome = pendingSwitch ? await pendingSwitch : null
    if (
      switchOutcome?.outcome === 'superseded' ||
      (switchOutcome?.outcome === 'moved' && switchOutcome.continued)
    ) {
      return
    }
    const moved = source === 'rebound' || switchOutcome?.outcome === 'moved'
    const stopped = this.stillStopped(stop, moved)
    if (!stopped) {
      return
    }
    const reason: WorkerRest['reason'] =
      hookRowAgentPhase(stop.row) === 'needs-you'
        ? 'needs-input'
        : agentVerdictDisplayMark(stop.row) === 'failed'
          ? 'errored'
          : 'finished'
    // A failure the agent typed is worded as chat workers word it; the screen adds nothing.
    const at = stop.row.mainAgent?.stateStartedAt ?? Date.now()
    const requestError =
      reason === 'errored'
        ? terminalRequestError(stop.row, {
            adapterLimit: this.deps.classifyLimit?.(stop.row, at),
            reasonText: switchOutcome?.outcome === 'unmoved' ? switchOutcome.reasonText : undefined
          })
        : null
    if (
      requestError &&
      stopped.target.kind === 'local' &&
      switchOutcome?.outcome === 'unmoved' &&
      switchOutcome.mayContinue
    ) {
      requestError.usageLimit = { ...requestError.usageLimit, mayContinue: true }
    }
    // A clean finish has the agent's own last words; an error or prompt is on the screen.
    const lastOutput = requestError
      ? undefined
      : (reason === 'finished' && (latest.lastAssistantMessage || stop.row.lastAssistantMessage)) ||
        (await this.readStopScreen(
          stopped.handle,
          reason === 'needs-input' ? stop.row.agentType : undefined
        ))
    const before = this.stillStopped(stop, moved)
    // One report per approval; the screen shows Claude's own reason for asking.
    const approval =
      reason === 'needs-input' && before?.target.kind === 'local'
        ? await this.deps.takeOpenApproval(stop.paneKey, before.target.dispatch.id)
        : null
    // Both reads awaited: the worker may have resumed, reported, or been handed a new Dispatch since.
    const resolved = this.stillStopped(stop, moved)
    if (
      !resolved ||
      (switchOutcome?.outcome !== 'moved' && this.incarnationOf(resolved.handle) !== incarnation)
    ) {
      return
    }
    // A failed turn already reported while its children ran is the same failure once they settle.
    const reportedFence =
      heldSwitch && !moved
        ? failedLeadTurnFence(stamp)
        : source === 'rebound'
          ? null
          : reportedFailedLeadFence(resolved.db, resolved.target, stop.row, reason)
    const sent = observeWorker(
      resolved.db,
      resolved.target,
      {
        presence: 'at-rest',
        // An approval seen on a prompt already reported is news of its own.
        fence:
          reportedFence ??
          `${incarnation}:${stamp}${approval ? `:approval:${approval.approvalId}` : ''}`,
        legacyStopKey: `${stop.paneKey}:${stamp}`,
        rest: {
          from: resolved.handle,
          turnStartedAt: stop.row.turnStartedAt,
          turnStartedAfterSequence: stop.turnStartedAfterSequence,
          reason,
          mailTaken: stop.mailTaken,
          latestCoordinatorSequence: stop.latestCoordinatorSequence,
          lastOutput,
          ...(requestError ? { requestError } : {}),
          ...(approval ? { approval } : {})
        }
      },
      this.deps
    )
    if (approval && sent) {
      this.deps.markApprovalReported(approval.approvalId)
    }
    return true
  }

  /** A prompt's dialog can paint after its hook or OSC 7501 signal posts. */
  private async readStopScreen(
    handle: string,
    awaitDialogFor?: string
  ): Promise<string | undefined> {
    const read = () =>
      this.deps.readScreen(handle).then((view) => redactWorkerTerminalView(view).tail)
    const showsDialog =
      awaitDialogFor === 'claude'
        ? showsClaudeDialog
        : awaitDialogFor === 'antigravity'
          ? showsAntigravityPermissionPrompt
          : null
    const dialog = showsDialog
      ? await firstWithin(this.deps.setTimer, () =>
          read().then((tail) => (showsDialog(tail) ? tail : null))
        )
      : null
    return (dialog ?? (await read().catch(() => undefined)))?.join('\n')
  }

  private stillStopped(stop: PreparedStop, moved: boolean) {
    const current = this.deps.readHookRow(stop.paneKey)
    // The new process can have a different idle row or no row, but a newer turn supersedes this stop.
    const held = stop.row.state === 'working' && agentLeadTurnFailedUnderChildWork(stop.row)
    const stamp = held ? terminalRowTurnEndedAt(stop.row) : limits.workerStopStamp(stop.row)
    const stopped =
      held && current && agentLeadTurnFailedUnderChildWork(current)
        ? terminalRowTurnEndedAt(current) === stamp
        : moved
          ? current?.state !== 'working' && (current?.turnStartedAt ?? 0) <= stamp
          : current !== null &&
            current.state !== 'working' &&
            limits.workerStopStamp(current) === stamp
    const resolved = stopped ? this.resolve(stop.paneKey) : null
    return resolved && workerTurnStopDispatchId(resolved.target) === stop.dispatchId
      ? resolved
      : null
  }

  private incarnationOf(handle?: string): string | null {
    return handle ? (this.deps.getProcessIncarnation(handle) ?? handle) : null
  }

  private resolve(paneKey: string) {
    return resolveTerminalWorkerDispatch(this.deps, paneKey)
  }
}
