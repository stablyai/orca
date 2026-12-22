import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeTerminalRead } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { WorkerApprovalPayload } from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import type { TerminalLimitSwitchOutcome } from '../../../terminal/recovery/terminal-usage-limit'
import type { TerminalAdapterLimitMatch } from './terminal-request-error'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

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
