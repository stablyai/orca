import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { isTerminalForegroundObservation } from '../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import type { DispatchContextRow } from '../orchestration/db/orchestration-records'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { matchesProcessIncarnation } from '../orchestration/terminal-authority/release/worker-terminal-process-liveness'
import { OrcaRuntimeWithSidebarTemporal } from '../sidebar-inputs/orca-runtime-sidebar-temporal'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import { OrcaRuntimeWithAgentTransitions } from './orca-runtime-agent-transitions'

const FOREGROUND_CHECK_TIMEOUT_MS = 2_000
const INTERRUPT_CONFIRMATION_TIMEOUT_MS = 10_000

const OrcaRuntimeSidebarBase: typeof OrcaRuntimeWithAgentTransitions = ORCA_SIDEBAR_INPUTS_IS_MAIN
  ? OrcaRuntimeWithSidebarTemporal
  : OrcaRuntimeWithAgentTransitions

function interruptRefused(reason: string): OrchestrationError {
  return new OrchestrationError(
    'terminal_interrupt_refused',
    `${reason} Worker not interrupted; the message was not sent.`,
    { effectsApplied: false }
  )
}

type InterruptRequest = {
  signal?: AbortSignal
  revalidateSender?: () => string
}

export abstract class OrcaRuntimeWithTerminalWorkerInterrupt extends OrcaRuntimeSidebarBase {
  private readonly terminalInterruptsInFlight = new WeakMap<
    RuntimePtyWorktreeRecord,
    { dispatchId: string; result: Promise<boolean> }
  >()

  /** Wait before admitting mail: normal mail delivery may steer the current turn. */
  async interruptTerminalWorkerTurn(
    dispatch: DispatchContextRow,
    request: InterruptRequest
  ): Promise<boolean> {
    const {
      assignee_handle: handle,
      assignee_pane_key: paneKey,
      process_incarnation: processIncarnation
    } = dispatch
    const db = this.getOrchestrationDb()
    const ptyId = processIncarnation?.slice(0, processIncarnation.lastIndexOf(':'))
    const pty = ptyId ? this.ptysById.get(ptyId) : undefined
    const incarnationId = pty?.incarnationId
    if (
      !handle ||
      !paneKey ||
      !processIncarnation ||
      !ptyId ||
      !pty ||
      !incarnationId ||
      !matchesProcessIncarnation(ptyId, incarnationId, processIncarnation)
    ) {
      throw interruptRefused('Orca could not verify the worker terminal.')
    }
    const ownsPane = () =>
      this.ptysById.get(ptyId) === pty &&
      pty.connected &&
      pty.incarnationId === incarnationId &&
      this.terminalHoldsKnownPane(pty, paneKey) &&
      db.getActiveDispatchForIdentity(handle, paneKey)?.id === dispatch.id &&
      db.isDispatchProcessCurrent({ dispatchId: dispatch.id, paneKey, processIncarnation })
    if (!ownsPane()) {
      throw interruptRefused('The pane no longer belongs to this worker.')
    }
    request.revalidateSender?.()
    const inFlight = this.terminalInterruptsInFlight.get(pty)
    if (inFlight?.dispatchId === dispatch.id) {
      return inFlight.result
    }
    const currentRun = db.getCurrentRunForPane(paneKey)?.id
    const result = this.stopWorkerTerminalTurn(pty, handle, incarnationId, () => {
      request.revalidateSender?.()
      if (
        request.signal?.aborted ||
        !ownsPane() ||
        db.getCurrentRunForPane(paneKey)?.id !== currentRun
      ) {
        throw interruptRefused('The worker terminal changed before the interrupt.')
      }
    })
    const operation = { dispatchId: dispatch.id, result }
    this.terminalInterruptsInFlight.set(pty, operation)
    try {
      return await result
    } finally {
      if (this.terminalInterruptsInFlight.get(pty) === operation) {
        this.terminalInterruptsInFlight.delete(pty)
      }
    }
  }

  private async stopWorkerTerminalTurn(
    pty: RuntimePtyWorktreeRecord,
    handle: string,
    incarnationId: string,
    assertOwnership: () => void
  ): Promise<boolean> {
    const { ptyId } = pty
    const agent = this.getPaneAgentForTuiIdle(ptyId)
    const controller = this.ptyController
    if (agent !== 'claude' && agent !== 'codex') {
      throw interruptRefused('Terminal interrupt supports Claude and Codex workers.')
    }
    const startedAt = pty.lastAgentStatusWorkingStartedAtEpochMs
    const confirmForeground = async () => {
      const inspect = controller?.supportsForegroundObservation?.(ptyId)
        ? controller.inspectProcess?.(ptyId, {
            foregroundOnly: true,
            expectedIncarnationId: incarnationId
          })
        : undefined
      const result = inspect ? await withTimeout(inspect, FOREGROUND_CHECK_TIMEOUT_MS, null) : null
      const evidence = result?.foregroundObservation
      if (
        !isTerminalForegroundObservation(evidence) ||
        evidence.verdict !== 'observed' ||
        evidence.ptyId !== ptyId ||
        evidence.ptyIncarnationId !== incarnationId ||
        evidence.foregroundKind !== 'non-shell' ||
        recognizeAgentProcess(evidence.processName)?.agent !== agent
      ) {
        throw interruptRefused('Orca could not verify the worker agent in the foreground.')
      }
    }

    let idle = false
    const readTurn = () => this.deliveryTuiVerdict(pty).verdict.kind
    try {
      await this.writeTerminalAction(ptyId, { interrupt: true }, '', {
        inputKind: 'orchestration',
        beforeWrite: confirmForeground,
        reserveWrite: () => {
          assertOwnership()
          const turn = readTurn()
          if (this.getPaneAgentForTuiIdle(ptyId) !== agent) {
            throw interruptRefused('The worker agent changed before the interrupt.')
          }
          if (
            turn !== 'working' ||
            pty.lastAgentStatusWorkingStartedAtEpochMs !== startedAt
          ) {
            idle = turn === 'ready-strong'
            throw interruptRefused('Orca could not verify the same active turn.')
          }
        }
      })
    } catch (error) {
      if (idle) {
        return true
      }
      throw error instanceof OrchestrationError
        ? error
        : interruptRefused('Orca could not write the interrupt to the worker terminal.')
    }

    const stopped = await this.terminalWait
      .wait(handle, {
        condition: 'tui-idle',
        timeoutMs: INTERRUPT_CONFIRMATION_TIMEOUT_MS,
        outlivesRenderer: true
      })
      .catch(() => null)
    return (
      stopped?.satisfied === true &&
      pty.connected &&
      pty.incarnationId === incarnationId &&
      this.ptysById.get(ptyId) === pty
    )
  }
}
