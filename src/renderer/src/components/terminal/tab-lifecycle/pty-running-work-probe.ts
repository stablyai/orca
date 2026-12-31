import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import {
  probePtyRunningWorkWithInspection,
  type PtyRunningWorkProbe
} from '../../../../../shared/terminal/pty/lifecycle/pty-running-work-probe'

export function probePtyRunningWork(
  ptyIds: readonly string[],
  options: { timeoutMs: number; leaveStoppedHost?: boolean }
): Promise<PtyRunningWorkProbe[]> {
  return probePtyRunningWorkWithInspection(ptyIds, options, (ptyId) =>
    // Close guards require host child-process evidence before acting.
    inspectRuntimeTerminalProcess(ptyId, {
      scanChildProcesses: true,
      ...(options.leaveStoppedHost ? { leaveStoppedHost: true } : {})
    })
  )
}
