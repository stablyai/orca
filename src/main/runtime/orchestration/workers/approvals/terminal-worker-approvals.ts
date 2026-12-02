/** Terminal worker permission approvals across providers: Claude via held PermissionRequest hooks
 *  and Antigravity via its interactive confirmation screen. */
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type {
  ClaudePermissionHold,
  ClaudePermissionHolds
} from '../../../../agent-hooks/server/claude-permission-hook-hold'
import type { AgentHookEventPayload } from '../../../../../shared/agent-hook-listener/listener-event'
import type {
  WorkerApprovalDecision,
  WorkerApprovalPayload
} from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import {
  resolveTerminalWorkerDispatch,
  type TerminalWorkerTurnStopsDeps
} from '../turn-stops/terminal-worker-turn-stops'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import {
  AntigravityTerminalApprovalHolds,
  type AntigravityTerminalApprovalHoldsDeps
} from './antigravity-terminal-approval-holds'
import { readClaudeToolRecord } from './claude-tool-result-close'
import type {
  TerminalWorkerApprovalAnswer,
  TerminalWorkerApprovalHoldsDeps
} from './terminal-worker-approval-hold'
import { TerminalWorkerApprovalHolds } from './terminal-worker-approval-holds'

export type TerminalWorkerApprovalsDeps = Omit<
  TerminalWorkerApprovalHoldsDeps,
  'readToolRecord' | 'now'
> &
  Partial<Pick<TerminalWorkerApprovalHoldsDeps, 'readToolRecord' | 'now'>> &
  Pick<AntigravityTerminalApprovalHoldsDeps, 'readAgentType' | 'isPaneWorking' | 'sendKey'>

export type RuntimeTerminalApprovalsHost = {
  workerTurnStopReportDeps: WorkerTurnStopReportDeps
  terminalWorkerResolution: Pick<
    TerminalWorkerTurnStopsDeps,
    'getDb' | 'getHandle' | 'getProcessIncarnation'
  >
  getPtyRecordForPaneKey: (
    paneKey: string
  ) => { ptyId: string; connectionId: string | null; isWsl: boolean | null } | null
  readCaughtUpRuledScreen: (ptyId: string) => { lines: readonly string[] } | null
  readAgentType: (paneKey: string) => string | undefined
  isPaneWorking: (paneKey: string) => boolean
  sendKey: (handle: string, key: string, beforeWrite: () => void) => Promise<boolean>
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
}

/** Wires both Claude hook holds and Antigravity screen holds from the runtime's pane accessors. */
export function createRuntimeTerminalWorkerApprovals(
  host: RuntimeTerminalApprovalsHost
): TerminalWorkerApprovals {
  return new TerminalWorkerApprovals({
    ...host.workerTurnStopReportDeps,
    resolveWorker: (paneKey) => {
      const resolved = resolveTerminalWorkerDispatch(host.terminalWorkerResolution, paneKey)
      // A remote attachment's coordinator answers at its Run home, which cannot reach this host yet.
      return resolved?.target.kind === 'local'
        ? { db: resolved.db, handle: resolved.handle, dispatch: resolved.target.dispatch }
        : null
    },
    canAnswerPane: (paneKey) => {
      const pty = host.getPtyRecordForPaneKey(paneKey)
      // Windows hooks print `{}` before they post; WSL and SSH relays answer for Claude.
      return process.platform !== 'win32' && pty !== null && pty.connectionId === null && !pty.isWsl
    },
    processIncarnation: (handle) => host.terminalWorkerResolution.getProcessIncarnation(handle),
    readScreen: (paneKey) => {
      const ptyId = host.getPtyRecordForPaneKey(paneKey)?.ptyId
      return ptyId ? (host.readCaughtUpRuledScreen(ptyId)?.lines ?? null) : null
    },
    readAgentType: host.readAgentType,
    isPaneWorking: host.isPaneWorking,
    sendKey: (handle, key, stillOpen) =>
      host.sendKey(handle, key, () => {
        if (!stillOpen()) {
          throw new Error('approval_prompt_left')
        }
      }),
    setTimer: host.setTimer
  })
}

export class TerminalWorkerApprovals implements ClaudePermissionHolds {
  private readonly claude: TerminalWorkerApprovalHolds
  private readonly antigravity: AntigravityTerminalApprovalHolds

  constructor(deps: TerminalWorkerApprovalsDeps) {
    this.claude = new TerminalWorkerApprovalHolds({
      ...deps,
      readToolRecord:
        deps.readToolRecord ??
        ((call) => readClaudeToolRecord(call.transcriptPath, call.toolUseId)),
      now: deps.now ?? Date.now
    })
    this.antigravity = new AntigravityTerminalApprovalHolds(deps)
  }

  admit(request: ClaudePermissionHold): boolean {
    return this.claude.admit(request)
  }

  observe(event: AgentHookEventPayload): void {
    this.claude.observe(event)
  }

  observePaneChange(change: AgentPaneChange): void {
    this.antigravity.observePaneChange(change)
  }

  async takeOpenApproval(
    paneKey: string,
    dispatchId: string
  ): Promise<WorkerApprovalPayload | null> {
    return (
      (await this.claude.takeOpenApproval(paneKey, dispatchId)) ??
      (await this.antigravity.takeOpenApproval(paneKey, dispatchId))
    )
  }

  markReported(approvalId: string): void {
    this.claude.markReported(approvalId)
    this.antigravity.markReported(approvalId)
  }

  isHeld(approvalId: string): boolean {
    return this.claude.isHeld(approvalId) || this.antigravity.isHeld(approvalId)
  }

  answer(input: {
    dispatchId: string
    approvalId: string
    decision: WorkerApprovalDecision
    message: string
  }): Promise<TerminalWorkerApprovalAnswer> {
    return this.antigravity.isHeld(input.approvalId)
      ? this.antigravity.answer(input)
      : this.claude.answer(input)
  }
}
