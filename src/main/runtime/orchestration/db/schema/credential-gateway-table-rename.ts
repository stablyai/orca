import type { OrchestrationDb } from '../orchestration-db'

/** Tables and columns of the credential gateway under their names before the rename, kept one
 *  release: renamed in place on open, before the tables are created under their new names. */
const TABLES = [
  ['model_relay_launches', 'credential_gateway_launches'],
  ['model_relay_usage', 'credential_gateway_usage'],
  ['model_relay_usage_daily', 'credential_gateway_usage_daily'],
  ['host_relay_certs', 'host_gateway_certs'],
  ['relay_pauses', 'gateway_pauses']
] as const

const COLUMNS = [
  ['federation_server_leases', 'relay_paused', 'gateway_paused'],
  ['host_gateway_certs', 'relay_url', 'gateway_url']
] as const

function hasTable(db: OrchestrationDb, name: string): boolean {
  return (
    db.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  )
}

export function renameLegacyGatewayTables(db: OrchestrationDb): void {
  for (const [legacy, name] of TABLES) {
    if (hasTable(db, legacy) && !hasTable(db, name)) {
      db.db.exec(`ALTER TABLE ${legacy} RENAME TO ${name}`)
    }
  }
  for (const [table, legacy, name] of COLUMNS) {
    if (hasTable(db, table) && db.hasColumn(table, legacy) && !db.hasColumn(table, name)) {
      db.db.exec(`ALTER TABLE ${table} RENAME COLUMN ${legacy} TO ${name}`)
    }
  }
}
