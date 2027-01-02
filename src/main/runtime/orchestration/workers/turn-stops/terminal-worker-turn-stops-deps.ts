import type { RuntimeTerminalRead } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { WorkerApprovalPayload } from '#shared/orchestration/approvals/worker-approval-payload'
import type { WorkerBackgroundWaitsDeps } from './worker-background-waits'

export type TerminalWorkerTurnStopsDeps = WorkerBackgroundWaitsDeps & {
  readScreen: (handle: string) => Promise<RuntimeTerminalRead>
  /** The pane's open approval Orca can answer. */
  takeOpenApproval: (paneKey: string, dispatchId: string) => Promise<WorkerApprovalPayload | null>
  /** Called only once the approval's escalation went out. */
  markApprovalReported: (approvalId: string) => void
}
