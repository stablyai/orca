import type { WorkerTurnStopReportDeps } from '../orchestration/workers/turn-stops/worker-turn-stop-report'
import type { LostWorkerReport } from '../orchestration/terminal-authority/runtime-legacy-worker-terminal-recovery-persistence'
import { terminalLastOutput } from '../terminal/output/tail/terminal-tail-read'
import * as LazyTerminalIo from './lazy-runtime-terminal-io'

export function createRuntimeLostWorkerReport(
  reportDeps: WorkerTurnStopReportDeps,
  getPty: (ptyId: string) => Parameters<typeof terminalLastOutput>[0]
): LostWorkerReport {
  return {
    reportDeps,
    lastOutput: async (ptyId) =>
      terminalLastOutput(getPty(ptyId)) ??
      (await LazyTerminalIo.loadTerminalHistoryLastOutput(ptyId))
  }
}
