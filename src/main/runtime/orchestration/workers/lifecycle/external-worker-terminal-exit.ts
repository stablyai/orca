import type { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import {
  deriveWorkerOutputReferenceFromSavedState,
  releaseCommitFieldsForCapturedArchive
} from '../archives/worker-output-archive'

/** What the runtime observed of one terminal's end. */
export type TerminalExitFacts = {
  paneRespawning?: boolean
  /** Its terminal host died under a running app, and nothing starts the pane again by itself. */
  hostCrashed?: boolean
  replacedWithResume?: boolean
  processDeathCertified?: boolean
  /** Asleep, restarting or lost with its host: the pane can run its agent again. */
  paneKept?: boolean
  /** The terminal that ended, which its handle may no longer name. */
  exited?: { ptyId: string; incarnationId: string | null | undefined }
}

/** Records that a terminal Orca never owned has ended, so its settled workers stop reading
 *  `retained`. Several workers may have reused one terminal; a live successor keeps its own row. */
export function releaseEndedExternalWorkerTerminals(
  db: OrchestrationDb,
  { processDeathCertified, paneKept, exited }: TerminalExitFacts,
  notify: WorkerTurnStopReportDeps['notify']
): void {
  // The handle may already name a successor, so only the exit itself says which process ended.
  if (!processDeathCertified || paneKept || !exited?.incarnationId) {
    return
  }
  try {
    releaseRowsOfEndedProcess(db, `${exited.ptyId}:${exited.incarnationId}`, notify)
  } catch (error) {
    // Bookkeeping only: the rest of the exit goes on and the row stays as it was.
    console.warn('[orchestration] could not record an ended external terminal', error)
  }
}

function releaseRowsOfEndedProcess(
  db: OrchestrationDb,
  processIncarnation: string,
  notify: WorkerTurnStopReportDeps['notify']
): void {
  const rows = db.db
    .prepare(
      `SELECT id FROM worker_terminal_resources
        WHERE process_incarnation = +? AND ownership_state = 'external'
          AND ((release_state = 'not_requested' AND retained_reason = 'external_terminal')
            OR (release_state = 'retained' AND retained_reason = 'user_requested'))`
    )
    .all(processIncarnation)
  for (const { id } of rows) {
    const resource =
      typeof id === 'string' ? db.workerTerminals.getWorkerTerminalResource(id) : undefined
    // A borrowed chat's history stays readable through its unreleased row.
    if (!resource || isStructuredWorkerHandle(resource.terminal_handle)) {
      continue
    }
    const settled = db.terminalReleases.settleDeadWorkerTerminalRelease({
      requestingDispatchId: resource.owner_dispatch_id,
      resourceId: resource.id,
      processIncarnation,
      expected: resource,
      allowExternal: true,
      output: (current) =>
        releaseCommitFieldsForCapturedArchive(
          deriveWorkerOutputReferenceFromSavedState({ resource: current })
        )
    })
    if (settled.disposition === 'released') {
      notify(`dispatch:${resource.owner_dispatch_id}`, 'status')
    }
  }
}
