import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { requireWorkerAuthority } from './worker-placement-topology'

/** Record created PTY custody before boot so user input can revoke ownership before worker-release cleanup.
 * Dispatch authority still waits for readiness; reused caller panes and structured sessions have no custody gap. */
export function recordCreatedWorkerTerminalCustody(
  runtime: OrcaRuntimeService,
  stage: {
    db: OrchestrationDb
    dispatchId: string
    worktreeId: string
    worktreeInstanceId?: string | null
    terminalHandle: string
  },
  created: boolean
): void {
  if (!created) {
    return
  }
  const authority = requireWorkerAuthority(runtime, stage.terminalHandle)
  stage.db.workerAuthority.recordCreatedWorkerTerminalCustody({
    dispatchId: stage.dispatchId,
    handle: stage.terminalHandle,
    paneKey: authority.paneKey,
    processIncarnation: authority.processIncarnation,
    worktreeId: stage.worktreeId,
    worktreeInstanceId: stage.worktreeInstanceId ?? null,
    hostScope: authority.hostScope ?? null
  })
}
