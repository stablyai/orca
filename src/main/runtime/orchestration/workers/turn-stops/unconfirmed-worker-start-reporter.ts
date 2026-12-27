import type { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkerDispatchRow } from '../../db/orchestration-records'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { redactWorkerTerminalView } from '../../terminal-authority/views/worker-terminal-redaction'
import type { AgentPromptReceipts } from '../../../terminal/input/agent-prompt-receipts'
import {
  observeUnconfirmedWorkerStart,
  observeWithheldRestartContinue,
  type UnconfirmedWorkerStart
} from './unconfirmed-worker-start'
import {
  CUT_BEFORE_BRIEF_EVIDENCE,
  describeUnconfirmedStartEvidence,
  describeWithheldContinue,
  RESTART_CUT_BEFORE_BRIEF_STAGES,
  SUBMIT_WITHHELD_STAGE,
  WITHHELD_AFTER_RESTART_EVIDENCE,
  type UnconfirmedStartDelivery
} from './unconfirmed-start-evidence'
import { failedWorkerStartHasOutput } from './failed-worker-start-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import { isTerminalHandle } from '../../../../../shared/terminal/terminal-handle-prefix'
import type { RuntimeTerminalRead } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalPromptSubmitHold } from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'

export type UnconfirmedWorkerStartReporterHost = {
  reportDeps: WorkerTurnStopReportDeps
  getDb(): OrchestrationDb | null
  settleRestartCutStart(db: OrchestrationDb, dispatchId: string): WorkerDispatchRow | undefined
  readTerminal(
    handle: string,
    options: { screen: true; limit: number }
  ): Promise<RuntimeTerminalRead>
  readPromptAftermath: AgentPromptReceipts['readAftermath']
}

/** Tells coordinators about a worker whose prompt Orca never saw begin a turn. */
export class UnconfirmedWorkerStartReporter {
  constructor(private readonly host: UnconfirmedWorkerStartReporterHost) {}

  /** Tells the coordinator once about a start whose turn Orca never saw begin, live or after a
   *  restart; a terminal's screen shows whether its brief still waits in the prompt. */
  async report(dispatchId: string, delivery?: UnconfirmedStartDelivery): Promise<void> {
    const db = this.host.getDb()
    // A paired server's start is settled by federation reconcile, not here.
    if (!db || db.federatedDispatches.getFederatedDispatch(dispatchId)) {
      return
    }
    const worker = this.host.settleRestartCutStart(db, dispatchId)
    if (worker?.state !== 'start_unknown') {
      return
    }
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    // A chat's Dispatch names its session; only a terminal worker has a screen to read.
    const handle = dispatch?.assignee_orca_session_id
      ? null
      : (dispatch?.assignee_handle ?? worker.agent_terminal_handle)
    const cut = RESTART_CUT_BEFORE_BRIEF_STAGES.has(worker.stage)
      ? { evidence: CUT_BEFORE_BRIEF_EVIDENCE }
      : {}
    const start: UnconfirmedWorkerStart =
      handle && isTerminalHandle(handle) && !isStructuredWorkerHandle(handle)
        ? {
            surface: 'terminal',
            // A reused terminal this start never took shows its user's own work.
            screen: failedWorkerStartHasOutput(db, worker, dispatch)
              ? await this.readScreen(handle)
              : undefined,
            ...(delivery
              ? {
                  evidence: describeUnconfirmedStartEvidence(
                    delivery,
                    delivery.prompt ? this.host.readPromptAftermath(handle, delivery.prompt) : null
                  )
                }
              : worker.stage === SUBMIT_WITHHELD_STAGE
                ? { evidence: WITHHELD_AFTER_RESTART_EVIDENCE }
                : cut)
          }
        : { surface: 'chat', ...cut }
    observeUnconfirmedWorkerStart(db, dispatchId, start, this.host.reportDeps)
  }

  /** Tells the coordinator once that a resumed worker's continue prompt waits unsent behind a
   *  dialog or someone's typing, as a start's withheld brief is told. */
  async reportWithheldContinue(
    dispatchId: string,
    handle: string,
    hold: RuntimeTerminalPromptSubmitHold
  ): Promise<void> {
    const db = this.host.getDb()
    if (!db) {
      return
    }
    const before = readWorkerPresence(db, dispatchId)
    const screen = await this.readScreen(handle)
    const after = readWorkerPresence(db, dispatchId)
    // Submitted and seen to work or rest during the read: the alert would be stale.
    if (after?.presence !== before?.presence || after?.generation !== before?.generation) {
      return
    }
    observeWithheldRestartContinue(
      db,
      dispatchId,
      { screen, evidence: describeWithheldContinue(hold) },
      this.host.reportDeps
    )
  }

  /** What a worker's terminal shows, with text still waiting in its prompt; undefined when unreadable. */
  readScreen(handle: string): Promise<string | undefined> {
    return this.host
      .readTerminal(handle, { screen: true, limit: 15 })
      .then((view) => {
        const { tail, draft } = redactWorkerTerminalView(view)
        // A held paste shows as a bare prompt; the composer's draft says what waits there.
        return [...tail, ...(draft ? [`Text waiting in its prompt: ${draft}`] : [])].join('\n')
      })
      .catch(() => undefined)
  }
}
