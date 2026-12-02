import { OrcaRuntimeWithAgentTransitions } from './orca-runtime-agent-transitions'
import { OrcaRuntimeWithSidebarTemporal } from '../sidebar-inputs/orca-runtime-sidebar-temporal'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type { DispatchContextRow } from '../orchestration/db/orchestration-records'
import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import { isTerminalForegroundObservation } from '../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import { allowTerminalMailAfterIdle } from '../orchestration/db/messages/terminal-mail-steering'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../orchestration/db/messages/mailbox-routing-page'

const TERMINAL_INTERRUPT_WRITE_TIMEOUT_MS = 2_000

const OrcaRuntimeSidebarBase: typeof OrcaRuntimeWithAgentTransitions = ORCA_SIDEBAR_INPUTS_IS_MAIN
  ? OrcaRuntimeWithSidebarTemporal
  : OrcaRuntimeWithAgentTransitions

export abstract class OrcaRuntimeWithTerminalWorkerInterrupt extends OrcaRuntimeSidebarBase {
  private readonly attemptedTerminalTurnInterrupts = new WeakMap<
    RuntimePtyWorktreeRecord,
    { incarnationId: string; turnStartedAt: number }
  >()

  /** The mail is already committed. The next idle edge uses the ordinary terminal delivery path. */
  interruptTerminalWorkerTurn(
    dispatch: DispatchContextRow,
    mailbox: string,
    nudge: () => void
  ): void {
    const handle = dispatch.assignee_handle
    const pty = handle ? this.terminalWorkerPty(handle) : undefined
    const paneKey = pty && this.paneOfPty(pty).paneKey
    const db = this.getOrchestrationDbIfAvailable()
    if (!handle || !pty?.connected || !paneKey || !db) {
      return
    }
    const { ptyId, incarnationId } = pty
    const ownsMailbox = () => {
      const currentRun = db.getCurrentRunForPane(paneKey)
      const currentAddress = currentRun ? `run:${currentRun.id}` : `dispatch:${dispatch.id}`
      return (
        mailbox === currentAddress &&
        this.terminalWorkerPty(handle) === pty &&
        this.paneOfPty(pty).paneKey === paneKey &&
        pty.connected &&
        pty.incarnationId === incarnationId &&
        db.getActiveDispatchForIdentity(handle, paneKey)?.id === dispatch.id &&
        db.isDispatchProcessCurrent({
          dispatchId: dispatch.id,
          paneKey,
          processIncarnation: this.getTerminalProcessIncarnation(handle)
        })
      )
    }
    if (!ownsMailbox()) {
      return
    }
    if (
      pty.lastAgentStatusObservedLive &&
      this.deliveryTuiVerdict(pty).verdict.kind === 'ready-strong'
    ) {
      allowTerminalMailAfterIdle(db.db, mailbox, ORCHESTRATION_DELIVERY_BATCH_LIMIT)
      nudge()
      return
    }
    const agent = this.getPaneAgentForTuiIdle(ptyId)
    const controller = this.ptyController
    const turnStartedAt = pty.lastAgentStatusWorkingStartedAtEpochMs
    const attempted = this.attemptedTerminalTurnInterrupts.get(pty)
    if (
      (agent !== 'claude' && agent !== 'codex') ||
      !incarnationId ||
      turnStartedAt == null ||
      (attempted?.incarnationId === incarnationId && attempted.turnStartedAt === turnStartedAt) ||
      !controller?.supportsForegroundObservation?.(ptyId) ||
      !pty.lastAgentStatusObservedLive ||
      pty.lastAgentStatus !== 'working'
    ) {
      return
    }
    this.attemptedTerminalTurnInterrupts.set(pty, { incarnationId, turnStartedAt })
    const signal = AbortSignal.timeout(TERMINAL_INTERRUPT_WRITE_TIMEOUT_MS)
    const fence = (targetPtyId: string) => {
      if (
        signal.aborted ||
        targetPtyId !== ptyId ||
        !ownsMailbox() ||
        pty.lastAgentStatus !== 'working' ||
        pty.lastAgentStatusWorkingStartedAtEpochMs !== turnStartedAt ||
        this.deliveryTuiVerdict(pty).verdict.kind === 'ready-strong'
      ) {
        throw new Error('terminal_worker_turn_changed')
      }
    }
    void this.sendTerminal(
      handle,
      { interrupt: true },
      {
        inputKind: 'orchestration',
        signal,
        beforeWrite: async (targetPtyId) => {
          fence(targetPtyId)
          const process = await controller.inspectProcess?.(ptyId, {
            foregroundOnly: true,
            expectedIncarnationId: incarnationId
          })
          const evidence = process?.foregroundObservation
          if (
            !isTerminalForegroundObservation(evidence) ||
            evidence.verdict !== 'observed' ||
            evidence.ptyId !== ptyId ||
            evidence.ptyIncarnationId !== incarnationId ||
            evidence.foregroundKind !== 'non-shell' ||
            recognizeAgentProcess(evidence.processName)?.agent !== agent
          ) {
            throw new Error('terminal_worker_agent_not_in_foreground')
          }
        },
        reserveWrite: fence
      }
    ).catch(() => {
      // The normal idle edge will deliver the mail even when the write cannot be proven.
    })
  }

  private terminalWorkerPty(handle: string) {
    try {
      return this.getTerminalPtyForHandle(handle).pty
    } catch {
      return undefined
    }
  }
}
