import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { makePaneKey, parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { DispatchContextRow } from '../orchestration/db/orchestration-records'
import { isEquivalentPaneKey } from '../orchestration/db/pane-key-match'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { matchesProcessIncarnation } from '../orchestration/terminal-authority/release/worker-terminal-process-liveness'
import { OrcaRuntimeWithSidebarTemporal } from '../sidebar-inputs/orca-runtime-sidebar-temporal'
import { TerminalInterruptForeground } from '../terminal/input/terminal-interrupt-foreground'
import {
  assertInterruptRequest,
  TerminalInterruptSenders,
  type InterruptRequest
} from '../terminal/input/terminal-interrupt-senders'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import { TerminalInterruptConfirmations } from '../terminal/wait/terminal-interrupt-confirmation'
import type { TuiIdleEvidenceSource } from '../terminal/wait/tui-idle-evidence-source'
import { OrcaRuntimeWithAgentTransitions } from './orca-runtime-agent-transitions'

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

type TerminalInterrupt = {
  dispatchId: string
  incarnationId: string
  workingSequence: number | undefined
  senders: TerminalInterruptSenders
}

export abstract class OrcaRuntimeWithTerminalWorkerInterrupt extends OrcaRuntimeSidebarBase {
  private readonly terminalInterruptsInFlight = new WeakMap<
    RuntimePtyWorktreeRecord,
    TerminalInterrupt
  >()
  private readonly interruptForeground = new TerminalInterruptForeground()
  private readonly interruptConfirmations = new TerminalInterruptConfirmations()

  protected override resolvePtyTuiIdleWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    super.resolvePtyTuiIdleWaiters(pty, ptyId)
    this.interruptConfirmations.onIdle(pty)
  }

  protected override resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    super.resolvePtyExitWaiters(pty, ptyId)
    this.interruptConfirmations.onIdle(pty)
  }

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
      !matchesProcessIncarnation(ptyId, incarnationId, processIncarnation) ||
      !this.workerTerminalHasLeaf(pty, paneKey)
    ) {
      throw interruptRefused('Orca could not verify the worker terminal.')
    }
    const ownsPane = () =>
      this.ptysById.get(ptyId) === pty &&
      pty.connected &&
      pty.incarnationId === incarnationId &&
      db.getActiveDispatchForIdentity(handle, paneKey)?.id === dispatch.id &&
      db.isDispatchProcessCurrent({ dispatchId: dispatch.id, paneKey, processIncarnation })
    if (!ownsPane()) {
      throw interruptRefused('The pane no longer belongs to this worker.')
    }
    assertInterruptRequest(request)
    const workingSequence = this.agentPromptLifecycleByPtyId.get(ptyId)?.workingSequence
    let operation = this.terminalInterruptsInFlight.get(pty)
    if (
      operation?.dispatchId !== dispatch.id ||
      operation.incarnationId !== incarnationId ||
      operation.workingSequence !== workingSequence ||
      operation.senders.signal.aborted
    ) {
      const currentRun = db.getCurrentRunForPane(paneKey)?.id
      const assertOwnership = () => {
        if (
          !ownsPane() ||
          db.getCurrentRunForPane(paneKey)?.id !== currentRun ||
          !this.workerTerminalHoldsPane(pty, paneKey)
        ) {
          throw interruptRefused('The worker terminal changed before the interrupt.')
        }
      }
      const senders: TerminalInterruptSenders = new TerminalInterruptSenders(
        (signal) =>
          this.stopWorkerTerminalTurn(pty, paneKey, incarnationId, signal, assertOwnership, () => {
            if (!senders.reserve()) {
              throw interruptRefused('No sender still has authority to interrupt this worker.')
            }
          }),
        () => {
          if (this.terminalInterruptsInFlight.get(pty) === created) {
            this.terminalInterruptsInFlight.delete(pty)
          }
        }
      )
      const created: TerminalInterrupt = {
        dispatchId: dispatch.id,
        incarnationId,
        workingSequence,
        senders
      }
      operation = created
      this.terminalInterruptsInFlight.set(pty, operation)
    }
    return operation.senders.wait(request)
  }

  private workerTerminalHasLeaf(pty: RuntimePtyWorktreeRecord, paneKey: string): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return !!pty.paneKey && isEquivalentPaneKey(pty.paneKey, paneKey)
    }
    const leafId = parsePaneKey(paneKey)?.leafId
    return this.getLeavesForPty(pty.ptyId).some((leaf) => leaf.leafId === leafId)
  }

  private workerTerminalHoldsPane(pty: RuntimePtyWorktreeRecord, paneKey: string): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return this.workerTerminalHasLeaf(pty, paneKey)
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
    paneKey: string,
    incarnationId: string,
    signal: AbortSignal,
    assertOwnership: () => void,
    reserve: () => void
  ): Promise<boolean> {
    const { ptyId } = pty
    const agent = this.getPaneAgentForTuiIdle(ptyId)
    if (agent !== 'claude' && agent !== 'codex') {
      throw interruptRefused('Terminal interrupt supports Claude and Codex workers.')
    }
    const workingSequence = () => this.agentPromptLifecycleByPtyId.get(ptyId)?.workingSequence
    const initialWorkingSequence = workingSequence()
    const startedAt = pty.lastAgentStatusWorkingStartedAtEpochMs
    const paneKeys = new Set([paneKey])
    for (const leaf of this.getLeavesForPty(ptyId)) {
      paneKeys.add(makePaneKey(leaf.tabId, leaf.leafId))
    }
    const restoredPaneKey = this.restoredOrchestrationAuthorityByPtyId.get(ptyId)?.paneKey
    if (restoredPaneKey) {
      paneKeys.add(restoredPaneKey)
    }
    const source: TuiIdleEvidenceSource = {
      ...this.tuiIdleEvidenceSource,
      getHookTurn: (id, agent) => this.readTuiIdleHookTurnForPty(id, agent, paneKeys)
    }
    const readTurn = () => this.deliveryTuiVerdict(pty, source).verdict.kind
    if (readTurn() === 'ready-strong') {
      assertOwnership()
      return true
    }
    let idle = false
    let confirmation: Promise<boolean> | undefined
    try {
      await this.writeTerminalAction(ptyId, { interrupt: true }, '', {
        inputKind: 'orchestration',
        beforeWrite: async () => {
          if (
            !(await this.interruptForeground.matches(
              this.ptyController,
              pty,
              incarnationId,
              agent,
              signal
            ))
          ) {
            throw interruptRefused('Orca could not verify the worker agent in the foreground.')
          }
        },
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
          reserve()
          confirmation = this.confirmWorkerTerminalTurn(pty, paneKey, signal, source)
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

    return confirmation ?? false
  }

  private confirmWorkerTerminalTurn(
    pty: RuntimePtyWorktreeRecord,
    paneKey: string,
    signal: AbortSignal,
    source: TuiIdleEvidenceSource
  ): Promise<boolean> {
    return this.interruptConfirmations.wait(
      pty,
      signal,
      () => {
        if (!pty.connected || this.ptysById.get(pty.ptyId) !== pty) {
          return false
        }
        const verdict = this.strictPtyTuiIdleVerdict(pty, source)
        return verdict.kind === 'ready-strong'
          ? true
          : verdict.kind === 'blocked'
            ? false
            : undefined
      },
      (check) =>
        this.subscribeAgentStatusRowChanges((key) => {
          if (isEquivalentPaneKey(key, paneKey)) {
            check()
          }
        })
    )
  }
}
