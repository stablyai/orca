import { shouldIgnoreInterruptIntent } from '../../../../../../shared/agent-status/lifecycle/agent-interrupt-intent'
import { hookRowAgentPhase } from '../../../../../../shared/agent-status/lifecycle/agent-transitions'
import { delayUnlessAborted } from '../../../../../../shared/concurrency/abort-aware-delay'
import { NATIVE_CHAT_QUESTION_STEP_MS } from '../../../../../../shared/native-chat/input/questions/native-chat-answer-stepping'
import {
  isNativeChatSupportedAgent,
  nativeChatStopSendsSecondEscape
} from '../../../../../../shared/native-chat/native-chat-agent-support'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
import { selectLatestAgentStatusRow } from '../../../../workspaces/process-listing/runtime-hook-agent-row-selection'
import {
  IDLE,
  INTERRUPTED,
  refuseWorkerInterrupt,
  type InterruptTurn
} from './worker-interrupt-receipts'

const INTERRUPT_TIMEOUT_MS = 10_000

export function prepareTerminalInterrupt(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  requireCurrent: () => { dispatch: DispatchContextRow; assignee: string }
): InterruptTurn | null {
  const { dispatch, assignee } = requireCurrent()
  if (runtime.sleptAgentHandleForPane(dispatch.assignee_pane_key) === assignee) {
    return null
  }
  const processCurrent = (target: string) => {
    const paneKey = runtime.getLiveTerminalPaneKey(target)
    return (
      paneKey !== null &&
      db.isDispatchProcessCurrent({
        dispatchId,
        paneKey,
        processIncarnation: runtime.getTerminalProcessIncarnation(target)
      })
    )
  }
  // The bound pane can remint its handle without inventorying terminals or worktrees.
  const handle = processCurrent(assignee)
    ? assignee
    : dispatch.assignee_pane_key && runtime.getTerminalHandleForPaneKey(dispatch.assignee_pane_key)
  if (!handle || !processCurrent(handle)) {
    throw refuseWorkerInterrupt('Orca could not verify the running terminal worker.')
  }
  const verdict = runtime.getTerminalLivenessVerdict(handle)
  if (verdict && verdict.status !== 'live') {
    throw refuseWorkerInterrupt('Orca could not verify the running terminal worker.')
  }
  const paneKey = runtime.getTerminalPaneKey(handle)
  const handles = new Set([handle, assignee])
  const status = () =>
    paneKey
      ? selectLatestAgentStatusRow({
          handles,
          paneKey,
          hookRows: runtime.getAgentStatusRowsForPane(paneKey)
        })
      : null
  const turn = status()
  if (!turn || turn.structuredHost || turn.restoredUnconfirmed) {
    throw refuseWorkerInterrupt('Orca could not verify the terminal worker’s current turn.')
  }
  const phase = hookRowAgentPhase(turn)
  if (phase === 'done' || phase === 'rest') {
    return null
  }
  if (
    !isNativeChatSupportedAgent(turn.agentType) ||
    shouldIgnoreInterruptIntent(turn.agentType, 'plain-escape')
  ) {
    throw refuseWorkerInterrupt('Orca cannot safely interrupt this terminal agent.')
  }
  return async (signal) => {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(INTERRUPT_TIMEOUT_MS)])
    const writeEscape = async (): Promise<boolean> => {
      const written = await runtime
        .sendTerminalAgentInterrupt(handle, {
          inputKind: 'orchestration',
          signal: timeout,
          requireWriteSettlement: true,
          beforeWrite: () => {
            requireCurrent()
            if (!processCurrent(handle)) {
              throw refuseWorkerInterrupt('The terminal process changed before the interrupt.')
            }
            const current = status()
            const currentPhase = current && hookRowAgentPhase(current)
            if (currentPhase === 'done' || currentPhase === 'rest') {
              throw new IdleBeforeTerminalInterrupt()
            }
            if (
              !current ||
              current.agentType !== turn.agentType ||
              current.turnStartedAt !== turn.turnStartedAt ||
              (current.state !== 'working' &&
                current.state !== 'blocked' &&
                current.state !== 'waiting') ||
              (turn.turnStartedAt === undefined &&
                (current.stateStartedAt !== turn.stateStartedAt || current.state !== turn.state))
            ) {
              throw refuseWorkerInterrupt(
                'The terminal worker’s turn changed before the interrupt.'
              )
            }
          }
        })
        .catch((error: unknown) => {
          if (error instanceof IdleBeforeTerminalInterrupt) {
            return null
          }
          throw error
        })
      if (!written) {
        return false
      }
      if (!written.accepted || written.bytesWritten === 0) {
        throw refuseWorkerInterrupt(
          'Orca could not confirm the interrupt reached the terminal worker.'
        )
      }
      return true
    }
    if (!(await writeEscape())) {
      return IDLE
    }
    if (nativeChatStopSendsSecondEscape(turn.agentType)) {
      await delayUnlessAborted(NATIVE_CHAT_QUESTION_STEP_MS, timeout)
      const current = status()
      const currentPhase = current && hookRowAgentPhase(current)
      if (currentPhase === 'working' || currentPhase === 'needs-you') {
        await writeEscape()
      }
    }
    const settled = await runtime
      .waitForTerminal(handle, {
        condition: 'tui-idle',
        timeoutMs: INTERRUPT_TIMEOUT_MS,
        signal: timeout
      })
      .catch(() => null)
    const currentStart = status()?.turnStartedAt
    const nextTurnBegan =
      currentStart !== undefined && currentStart > (turn.turnStartedAt ?? turn.stateStartedAt)
    if ((!settled?.satisfied && !nextTurnBegan) || !processCurrent(handle)) {
      throw refuseWorkerInterrupt('Orca could not confirm the terminal worker’s turn ended.')
    }
    return INTERRUPTED
  }
}

class IdleBeforeTerminalInterrupt extends Error {}
