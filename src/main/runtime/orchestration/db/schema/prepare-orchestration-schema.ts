import type Database from '../../../../sqlite/sync-database'
import { installOpenBotRequestsSchema } from '../bot-requests/bot-request-open-index'
import { SCHEMA_VERSION } from '../contract-constants'
import { installOrchestrationCacheRevisions } from '../cache-revisions/orchestration-cache-revisions'
import { backfillFederatedStubHomeRuns } from '../federation/federated-stub-home-run-backfill'
import { migratePairedServerAccessFromAllowances } from '../federation/paired-server-access-migration'
import { installUnreadWorkerReportDispatchesSchema } from '../messages/unread-worker-report-dispatches-schema'
import { createPeerRunQueueTriggers } from '../peer-runs/peer-run-queue-sql'
import {
  installRemovedWorkCapture,
  isRemovedWorkCaptureIntact
} from '../reset/removed-orchestration-work-store'
import {
  createCoordinatorMailRoutingTrigger,
  createRunCoordinatorAddressTriggers,
  rememberCurrentRunCoordinatorHandles
} from '../runs/run-coordinator-mail-routing'
import { reconcileSettledWorkerDispatches } from '../worker-dispatch/worker-dispatch-settlement'
import { installWorkerTerminalPriorOwnerIndex } from '../worker-terminal/worker-terminal-prior-owner-index'
import { installWorkerTerminalReleaseAttempts } from '../worker-terminal/worker-terminal-release-attempt'
import { createTables } from './create-tables'
import {
  ensurePostMigrationColumns,
  ensureRuntimeIndexesAndTriggers
} from './ensure-runtime-schema-indexes'
import { migrate } from './migrate'
import { refreshOutstandingDeliveryTrigger } from './migrate-v41'
import { backfillStructuredWorkerOrcaSessionIds } from './structured-worker-orca-session-backfill'
import { installWorkerDockSchema } from './worker-dock-schema'

/** Schema versions main compares on reopen before skipping persistent preparation. */
export type OrchestrationSchemaFingerprint = {
  userVersion: number
  schemaVersion: number
}

export function readOrchestrationSchemaFingerprint(
  db: Database.Database
): OrchestrationSchemaFingerprint {
  return {
    userVersion: Number(db.pragma('user_version', { simple: true })),
    schemaVersion: Number(db.pragma('schema_version', { simple: true }))
  }
}

export function matchesOrchestrationSchemaFingerprint(
  db: Database.Database,
  prepared: OrchestrationSchemaFingerprint
): boolean {
  const current = readOrchestrationSchemaFingerprint(db)
  return (
    current.userVersion === SCHEMA_VERSION &&
    current.userVersion === prepared.userVersion &&
    current.schemaVersion === prepared.schemaVersion
  )
}

/** Persistent tables, migrations, triggers and backfills: shared by main's sync open and the worker. */
export function prepareOrchestrationSchema(db: Database.Database): OrchestrationSchemaFingerprint {
  createTables(db)
  // Read before migrate, which drops the capture triggers it may need to rebuild around.
  const removedWorkCaptureWasIntact = isRemovedWorkCaptureIntact(db)
  migrate(db)
  migratePairedServerAccessFromAllowances(db)
  installWorkerDockSchema(db)
  refreshOutstandingDeliveryTrigger(db)
  installWorkerTerminalPriorOwnerIndex({ db })
  installWorkerTerminalReleaseAttempts({ db })
  ensurePostMigrationColumns(db)
  createRunCoordinatorAddressTriggers(db)
  createPeerRunQueueTriggers(db)
  backfillFederatedStubHomeRuns(db)
  // After every open step that creates Runs, before any step that deletes work.
  installRemovedWorkCapture(db, removedWorkCaptureWasIntact)
  backfillStructuredWorkerOrcaSessionIds(db)
  ensureRuntimeIndexesAndTriggers(db)
  installUnreadWorkerReportDispatchesSchema(db)
  installOpenBotRequestsSchema(db)
  reconcileSettledWorkerDispatches(db)
  createCoordinatorMailRoutingTrigger(db)
  rememberCurrentRunCoordinatorHandles(db)
  installOrchestrationCacheRevisions(db)
  return readOrchestrationSchemaFingerprint(db)
}
