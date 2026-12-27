import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'
import { adoptLegacyRunIfNeeded } from './adopt-legacy-run'
import { ORCHESTRATION_LEGACY_RUN_ID as LEGACY_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import { LEGACY_CONTRACT_VERSION } from '../contract-constants'
import { ORCHESTRATION_CONTRACT_VERSION as CURRENT_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { hasLifecycleRejectionMarker } from '../lifecycle-rejection-marker'
import type { OrchestrationDb } from '../orchestration-db'

export function migrateLegacyContractStorage(db: Database.Database): void {
  if (!hasColumn(db, 'dispatch_contexts', 'contract_version')) {
    db.exec(
      `ALTER TABLE dispatch_contexts
       ADD COLUMN contract_version INTEGER NOT NULL DEFAULT ${CURRENT_CONTRACT_VERSION}`
    )
  }
  if (!hasColumn(db, 'dispatch_contexts', 'launch_token_hash')) {
    db.exec('ALTER TABLE dispatch_contexts ADD COLUMN launch_token_hash TEXT')
  }
  if (!hasColumn(db, 'messages', 'delivery_contract')) {
    db.exec(
      `ALTER TABLE messages
       ADD COLUMN delivery_contract TEXT NOT NULL DEFAULT 'current_delivery'
       CHECK(delivery_contract IN ('legacy_direct', 'current_delivery', 'audit_only'))`
    )
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_messages_delivery_contract
      ON messages(run_id, delivery_contract, to_handle, read, sequence);

    CREATE TABLE IF NOT EXISTS legacy_adoptions (
      source_run_id        TEXT PRIMARY KEY,
      adopted_run_id       TEXT UNIQUE NOT NULL,
      scheduler_state_lost INTEGER NOT NULL,
      adopted_at           TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS legacy_compatibility_principals (
      id                  TEXT PRIMARY KEY,
      run_id              TEXT NOT NULL,
      dispatch_id         TEXT,
      role                TEXT NOT NULL CHECK(role IN ('worker', 'coordinator')),
      host_scope          TEXT NOT NULL,
      terminal_handle     TEXT NOT NULL,
      pane_key            TEXT NOT NULL,
      launch_token_hash   TEXT NOT NULL,
      process_incarnation TEXT,
      status              TEXT NOT NULL
        CHECK(status IN ('committed', 'settled', 'revoked')),
      CHECK(
        (role = 'worker' AND dispatch_id IS NOT NULL) OR
        (role = 'coordinator' AND dispatch_id IS NULL)
      ),
      UNIQUE(role, run_id, dispatch_id)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_principal_coordinator
      ON legacy_compatibility_principals(run_id)
      WHERE role = 'coordinator';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_principal_dispatch
      ON legacy_compatibility_principals(dispatch_id)
      WHERE role = 'worker';

    CREATE TABLE IF NOT EXISTS legacy_operation_receipts (
      principal_id   TEXT NOT NULL,
      operation_key  TEXT NOT NULL,
      method         TEXT NOT NULL,
      payload_hash   TEXT NOT NULL,
      effect_id      TEXT NOT NULL,
      response_json  TEXT NOT NULL,
      completed_at   TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY(principal_id, operation_key)
    );

    CREATE TABLE IF NOT EXISTS legacy_mail_receipts (
      principal_id    TEXT NOT NULL,
      message_id      TEXT NOT NULL,
      acknowledged_at TEXT,
      PRIMARY KEY(principal_id, message_id)
    );
  `)

  db.prepare(
    `UPDATE dispatch_contexts
       SET contract_version = ?
       WHERE run_id = ? AND capability_hash IS NULL`
  ).run(LEGACY_CONTRACT_VERSION, LEGACY_RUN_ID)
  classifyLegacyMessageContracts(db, LEGACY_RUN_ID, false)
  ensureLegacySchedulerLossColumn(db)
  adoptLegacyRunIfNeeded(db)
}

export function classifyLegacyMessageContracts(
  db: Database.Database,
  runId: string,
  adoptedOnly: boolean
): void {
  const contractFilter = adoptedOnly
    ? " AND delivery_contract IN ('legacy_direct', 'audit_only')"
    : ''
  db.prepare(
    `UPDATE messages SET delivery_contract = 'legacy_direct'
       WHERE run_id = ?${contractFilter}`
  ).run(runId)
  const rows = db
    .prepare(`SELECT id, payload FROM messages WHERE run_id = ?${contractFilter}`)
    .all(runId)
  const markAuditOnly = db.prepare(
    "UPDATE messages SET delivery_contract = 'audit_only' WHERE id = ? AND run_id = ?"
  )
  for (const row of rows) {
    if (typeof row.payload === 'string' && hasLifecycleRejectionMarker(row.payload)) {
      markAuditOnly.run(row.id, runId)
    }
  }
}

export function migrateLegacySchedulerLossProvenance(orchestration: OrchestrationDb): void {
  const { db } = orchestration
  ensureLegacySchedulerLossColumn(db)
  adoptLegacyRunIfNeeded(db)
  const adoption = orchestration.legacyPrincipals.getLegacyAdoption()
  if (adoption) {
    classifyLegacyMessageContracts(db, adoption.adopted_run_id, true)
  }
}

export function ensureLegacySchedulerLossColumn(db: Database.Database): void {
  if (!hasColumn(db, 'coordinator_runs', 'scheduler_lost_at')) {
    db.exec('ALTER TABLE coordinator_runs ADD COLUMN scheduler_lost_at TEXT')
  }
}
