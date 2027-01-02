import { startDeadlineWhileOrcaIsHere } from '@/runtime/orca-away/orca-away-status'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import {
  probePtyRunningWorkWithInspection,
  type PtyRunningWorkProbe
} from '#shared/terminal/pty/lifecycle/pty-running-work-probe'

export function probePtyRunningWork(
  ptyIds: readonly string[],
  options: { timeoutMs: number; leaveStoppedHost?: boolean; closing?: boolean }
): Promise<PtyRunningWorkProbe[]> {
  const timing = options.closing
    ? { ...options, startDeadline: startDeadlineWhileOrcaIsHere }
    : options
  return probePtyRunningWorkWithInspection(ptyIds, timing, (ptyId) =>
    // Close guards require host child-process evidence before acting.
    inspectRuntimeTerminalProcess(ptyId, {
      scanChildProcesses: true,
      ...(options.leaveStoppedHost ? { leaveStoppedHost: true } : {}),
      ...(options.closing ? { closing: true } : {})
    })
  )
}
