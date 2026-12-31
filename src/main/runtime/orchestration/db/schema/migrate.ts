import { createMailboxDeliveryIndexesIfPossible } from './schema-column-probes'
import { resolveOrchestrationMigrationStartVersion } from './orchestration-schema-version-skew'
import { DROP_CACHE_REVISION_TRIGGERS_SQL } from '../cache-revisions/orchestration-cache-revision-schema'
import { SCHEMA_VERSION } from '../contract-constants'
import type { OrchestrationDb } from '../orchestration-db'
import { applySchemaMigrationsV13ToV30 } from './migrate-v13-v30'
import { applySchemaMigrationsV2ToV12 } from './migrate-v2-v12'
import { migrateMailboxPointerEnterV33 } from './migrate-mailbox-pointer-enter-v33'
import { migrateRoleMailboxDeliveryV34 } from './migrate-role-mailbox-delivery-v34'
import { migrateV35 } from './migrate-v35'
import { migrateV36 } from './migrate-v36'
import { migrateV37 } from './migrate-v37'
import { migrateV38 } from './migrate-v38'
import { migrateV39 } from './migrate-v39'
import { migrateV40 } from './migrate-v40'
import { DERIVED_DELIVERY_SCHEMA_SQL, migrateV41 } from './migrate-v41'
import { migrateV42 } from './migrate-v42'
import { migrateV43 } from './migrate-v43'
import { migrateV44 } from './migrate-v44'
import { migrateV45 } from './migrate-v45'
import { migrateV46 } from './migrate-v46'
import { migrateV47 } from './migrate-v47'
import { migrateV48 } from './migrate-v48'
import { migrateV49 } from './migrate-v49'
import { migrateV50 } from './migrate-v50'
import { migrateV51 } from './migrate-v51'
import { migrateV52 } from './migrate-v52'
import { migrateV53 } from './migrate-v53'
import { migrateV54 } from './migrate-v54'
import { migrateV55 } from './migrate-v55'
import { migrateV56 } from './migrate-v56'
import { migrateV58 } from './migrate-v58'
import { DROP_REMOVED_WORK_TRIGGERS_SQL } from '../reset/removed-orchestration-work-store'
import { DROP_WORKER_USAGE_HISTORY_TRIGGER_SQL } from '../../workers/usage/worker-usage-history-schema'

// CREATE TABLE IF NOT EXISTS won't alter existing tables; migrate atomically before bumping user_version.
export function migrate(orchestration: OrchestrationDb): void {
  const { db } = orchestration
  const storedVersion = Number(db.pragma('user_version', { simple: true }))
  const current = resolveOrchestrationMigrationStartVersion(db, storedVersion, SCHEMA_VERSION)
  if (current >= SCHEMA_VERSION) {
    return
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(
      'DROP TRIGGER IF EXISTS trg_deliveries_one_outstanding; DROP VIEW IF EXISTS outstanding_deliveries;'
    )
    // Why: their bodies name columns a step may drop or rebuild; the open after migrate recreates them.
    db.exec(`${DROP_REMOVED_WORK_TRIGGERS_SQL} ${DROP_WORKER_USAGE_HISTORY_TRIGGER_SQL}`)
    db.exec(DROP_CACHE_REVISION_TRIGGERS_SQL)
    applySchemaMigrationsV2ToV12(db, current)
    applySchemaMigrationsV13ToV30(orchestration, current)
    migrateMailboxPointerEnterV33(db, current)
    migrateRoleMailboxDeliveryV34(db, current)
    migrateV35(db, current)
    migrateV36(db, current)
    migrateV37(db, current)
    migrateV38(db, current)
    migrateV39(db, current)
    migrateV40(db, current)
    // Run v41 after older steps that recreate the unique index.
    migrateV41(db, current)
    migrateV42(db, current)
    migrateV43(db, current)
    migrateV44(db, current)
    migrateV45(db, current)
    migrateV46(db, current)
    migrateV47(db, current)
    migrateV48(db, current)
    migrateV49(db, current)
    migrateV50(db, current)
    migrateV51(db, current)
    migrateV52(db, current)
    migrateV53(db, current)
    migrateV54(db, current)
    migrateV55(db, current)
    migrateV56(db, current)
    migrateV58(db, current)
    createMailboxDeliveryIndexesIfPossible(db)
    // Recreate derived objects after table rebuilds; existing views would prevent RENAME.
    db.exec(DERIVED_DELIVERY_SCHEMA_SQL)
    db.pragma(`user_version = ${SCHEMA_VERSION}`)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
