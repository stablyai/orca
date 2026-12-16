/** Terminal worker permission approvals across providers: Claude via held PermissionRequest hooks
 *  and Antigravity via its interactive confirmation screen. */
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type {
  ClaudePermissionHold,
  ClaudePermissionHolds
} from '../../../../agent-hooks/server/claude-permission-hook-hold'
import type { AgentHookEventPayload } from '../../../../../shared/agent-hook-listener/listener-event'
import type {
  WorkerApprovalAnswerDecision,
  WorkerApprovalPayload
} from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import type { RuntimeTerminalRowMetadata } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalSend } from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { RuntimeTerminalWriteOptions } from '../../../terminal/input/runtime-terminal-writer'
import { redactWorkerTerminalLines } from '../../terminal-authority/views/worker-terminal-redaction'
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
  Pick<
    AntigravityTerminalApprovalHoldsDeps,
    'readAgentType' | 'isPaneWorking' | 'sendKey' | 'readRuledScreen'
  >

export type RuntimeTerminalApprovalsHost = {
  workerTurnStopReportDeps: WorkerTurnStopReportDeps
  terminalWorkerResolution: Pick<
    TerminalWorkerTurnStopsDeps,
    'getDb' | 'getHandle' | 'getProcessIncarnation'
  >
  getPtyRecordForPaneKey: (
    paneKey: string
  ) => { ptyId: string; connectionId: string | null; isWsl: boolean | null } | null
  readCaughtUpRuledScreen: (ptyId: string) => {
    lines: readonly string[]
    tailRows?: readonly RuntimeTerminalRowMetadata[]
  } | null
  readAgentType: (paneKey: string) => string | undefined
  isPaneWorking: (paneKey: string) => boolean
  sendTerminal: (
    handle: string,
    action: { text?: string; enter?: boolean; interrupt?: boolean },
    options: RuntimeTerminalWriteOptions
  ) => Promise<RuntimeTerminalSend>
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
      const screen = ptyId ? host.readCaughtUpRuledScreen(ptyId) : null
      return screen ? redactWorkerTerminalLines(screen.lines, screen.tailRows).lines : null
    },
    readRuledScreen: (paneKey) => {
      const ptyId = host.getPtyRecordForPaneKey(paneKey)?.ptyId
      return ptyId ? host.readCaughtUpRuledScreen(ptyId) : null
    },
    readAgentType: host.readAgentType,
    isPaneWorking: host.isPaneWorking,
    sendKey: (handle, key, stillOpen) => {
      let chunks = 0
      return host
        .sendTerminal(
          handle,
          { text: key },
          {
            inputKind: 'orchestration',
            bypassPluginHooks: true,
            beforeWrite: (_ptyId, data) => {
              chunks += 1
              if (chunks !== 1 || data !== key) {
                throw new Error('approval_key_mismatch')
              }
              if (!stillOpen()) {
                throw new Error('approval_prompt_left')
              }
            }
          }
        )
        .then(
          (result) =>
            result.accepted &&
            chunks === 1 &&
            result.bytesWritten === Buffer.byteLength(key, 'utf8'),
          () => false
        )
    },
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

  hasOpenApproval(paneKey?: string): boolean {
    return this.claude.hasOpenApproval(paneKey) || this.antigravity.hasOpenApproval(paneKey)
  }

  async answer(input: {
    dispatchId: string
    approvalId: string
    decision: WorkerApprovalAnswerDecision
    message: string
  }): Promise<TerminalWorkerApprovalAnswer> {
    const decision = input.decision
    if (decision !== 'allow' && decision !== 'deny') {
      if (!this.isHeld(input.approvalId)) {
        return {
          ok: false,
          code: 'approval_not_open',
          message: `Approval ${input.approvalId} is no longer open; nothing was answered.`
        }
      }
      return {
        ok: false,
        code: 'approval_option_missing',
        message: `Approval ${input.approvalId} offers no way to allow it for this session. A person must answer it in the worker's terminal.`
      }
    }
    const resolved = { ...input, decision }
    return this.antigravity.isHeld(input.approvalId)
      ? this.antigravity.answer(resolved)
      : this.claude.answer(resolved)
  }
}
