import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { isTerminalForegroundObservation } from '../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { DispatchContextRow } from '../orchestration/db/orchestration-records'
import { isEquivalentPaneKey } from '../orchestration/db/pane-key-match'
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

type TerminalInterrupt = {
  dispatchId: string
  incarnationId: string
  workingSequence: number | undefined
  senders: Set<InterruptRequest>
  result: Promise<boolean>
}

function assertInterruptSender(request: InterruptRequest): void {
  if (request.signal?.aborted) {
    throw new OrchestrationError('request_aborted', 'The interrupt send was cancelled.')
  }
  request.revalidateSender?.()
}

function hasInterruptSender(senders: Set<InterruptRequest>): boolean {
  for (const request of senders) {
    try {
      assertInterruptSender(request)
      return true
    } catch {
      // Another pending sender can still authorize the same interrupt.
    }
  }
  return false
}

export abstract class OrcaRuntimeWithTerminalWorkerInterrupt extends OrcaRuntimeSidebarBase {
  private readonly terminalInterruptsInFlight = new WeakMap<
    RuntimePtyWorktreeRecord,
    TerminalInterrupt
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
      this.workerTerminalHoldsPane(pty, paneKey) &&
      db.getActiveDispatchForIdentity(handle, paneKey)?.id === dispatch.id &&
      db.isDispatchProcessCurrent({ dispatchId: dispatch.id, paneKey, processIncarnation })
    if (!ownsPane()) {
      throw interruptRefused('The pane no longer belongs to this worker.')
    }
    assertInterruptSender(request)
    const workingSequence = this.agentPromptLifecycleByPtyId.get(ptyId)?.workingSequence
    let operation = this.terminalInterruptsInFlight.get(pty)
    if (
      operation?.dispatchId !== dispatch.id ||
      operation.incarnationId !== incarnationId ||
      operation.workingSequence !== workingSequence
    ) {
      const currentRun = db.getCurrentRunForPane(paneKey)?.id
      const senders = new Set([request])
      const result = this.stopWorkerTerminalTurn(pty, handle, incarnationId, () => {
        if (!ownsPane() || db.getCurrentRunForPane(paneKey)?.id !== currentRun) {
          throw interruptRefused('The worker terminal changed before the interrupt.')
        }
        if (!hasInterruptSender(senders)) {
          throw interruptRefused('No sender still has authority to interrupt this worker.')
        }
      })
      operation = { dispatchId: dispatch.id, incarnationId, workingSequence, senders, result }
      this.terminalInterruptsInFlight.set(pty, operation)
    } else {
      operation.senders.add(request)
    }
    try {
      const confirmed = await operation.result
      assertInterruptSender(request)
      return confirmed
    } finally {
      operation.senders.delete(request)
      if (this.terminalInterruptsInFlight.get(pty) === operation) {
        this.terminalInterruptsInFlight.delete(pty)
      }
    }
  }

  private workerTerminalHoldsPane(pty: RuntimePtyWorktreeRecord, paneKey: string): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return !!pty.paneKey && isEquivalentPaneKey(pty.paneKey, paneKey)
    }
    const leafId = parsePaneKey(paneKey)?.leafId
    // A leaf keeps its identity when it moves to another tab.
    const leaf = leafId ? this.mainLayoutWorkspace(pty.worktreeId)?.leaves?.[leafId] : undefined
    return (
      leaf?.ptyId === pty.ptyId &&
      !leaf.sleeping &&
      (leaf.incarnationId === undefined || leaf.incarnationId === pty.incarnationId)
    )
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
    const workingSequence = () => this.agentPromptLifecycleByPtyId.get(ptyId)?.workingSequence
    const initialWorkingSequence = workingSequence()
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
            workingSequence() !== initialWorkingSequence ||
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
