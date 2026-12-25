import type Database from '../../../../sqlite/sync-database'
import { SESSION_ARCHIVE_SCHEMA_SQL } from '../session-archive/session-archive-schema-sql'
import { FEDERATION_LEASE_SCHEMA_SQL } from '../federation/federation-lease-store'
import { WAKE_HOLD_SCHEMA_SQL } from '../federation/wake-hold-store'
import { GATEWAY_PAUSE_SCHEMA_SQL } from '../federation/gateway-pause-store'
import { HOST_REGISTRY_SCHEMA_SQL } from '../hosts/host-registry-store'
import { HOST_PLACEMENT_SCHEMA_SQL } from '../hosts/host-placement-store'
import { HOST_WORK_NEEDS_SCHEMA_SQL } from '../hosts/host-work-needs-store'
import { WORK_USAGE_SCHEMA_SQL } from '../hosts/work-usage-store'
import { WORKER_ATTACHMENT_SCHEMA_SQL } from '../worker-dispatch/worker-attachment-store'
import { HOST_JOB_SCHEMA_SQL } from '../hosts/host-job-store'
import { HOST_POOL_SCHEMA_SQL } from '../hosts/host-pool-store'
import { HOST_GATEWAY_CERT_SCHEMA_SQL } from '../hosts/host-gateway-cert-store'
import { HOST_REPO_SCHEMA_SQL } from '../hosts/host-repo-store'
import { HOST_DRAIN_SCHEMA_SQL } from '../hosts/host-drain-store'
import { HOST_FLEET_ROLE_SCHEMA_SQL } from '../hosts/host-fleet-role-store'
import { WORKER_TRANSFER_SCHEMA_SQL } from '../worker-dispatch/worker-transfer-store'
import { WORKER_JOIN_SCHEMA_SQL } from '../../worker-join/worker-join-schema'
import { FLEET_EVENT_SCHEMA_SQL } from '../fleet/fleet-event-store'
import { QUEUED_MOVE_SCHEMA_SQL } from '../fleet/queued-move-store'
import { HOST_BOT_COPY_SCHEMA_SQL } from '../../../../bots/host-bot-copies/host-bot-copy-store'

/** Fleet DDL (all CREATE ... IF NOT EXISTS); new fleet tables are added here only. */
export const FLEET_SCHEMA_SQL: readonly string[] = [
  FEDERATION_LEASE_SCHEMA_SQL,
  WAKE_HOLD_SCHEMA_SQL,
  GATEWAY_PAUSE_SCHEMA_SQL,
  SESSION_ARCHIVE_SCHEMA_SQL,
  HOST_REGISTRY_SCHEMA_SQL,
  HOST_PLACEMENT_SCHEMA_SQL,
  HOST_JOB_SCHEMA_SQL,
  HOST_POOL_SCHEMA_SQL,
  HOST_GATEWAY_CERT_SCHEMA_SQL,
  HOST_REPO_SCHEMA_SQL,
  HOST_WORK_NEEDS_SCHEMA_SQL,
  WORK_USAGE_SCHEMA_SQL,
  WORKER_ATTACHMENT_SCHEMA_SQL,
  HOST_DRAIN_SCHEMA_SQL,
  FLEET_EVENT_SCHEMA_SQL,
  QUEUED_MOVE_SCHEMA_SQL,
  WORKER_JOIN_SCHEMA_SQL,
  HOST_FLEET_ROLE_SCHEMA_SQL,
  WORKER_TRANSFER_SCHEMA_SQL,
  HOST_BOT_COPY_SCHEMA_SQL
]

export function createFleetTables(db: Database.Database): void {
  db.exec(FLEET_SCHEMA_SQL.join('\n'))
}
