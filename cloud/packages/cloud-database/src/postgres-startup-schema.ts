import { applyOnlineSchema, applyPostgresSchema } from '@orca-cloud/postgres-schema'
import type { CloudDatabase, OpenCloudDatabaseInput } from './cloud-database.js'
import { applyOwnedPostgresSchema } from './schema-migration-owner.js'

type RunTransaction = <T>(operation: (transaction: CloudDatabase) => Promise<T>) => Promise<T>

// Keeps one connection for the whole run, since the migration lock belongs to its session.
type OnOneConnection = (
  run: (session: CloudDatabase, transaction: RunTransaction) => Promise<void>
) => Promise<void>
type StartupSchemaInput = Pick<
  OpenCloudDatabaseInput,
  'service' | 'schemaStatements' | 'migrationOwner' | 'onlineSchemaStatements'
> & { lockTimeoutMs: number }

// The schema steps of one PostgreSQL boot, in order: the service's own statements, then the
// additions to tables in use.
export async function applyPostgresStartupSchema(
  input: StartupSchemaInput,
  database: CloudDatabase,
  onOneConnection: OnOneConnection
): Promise<void> {
  const { service, onlineSchemaStatements = [] } = input
  await applyServiceSchema(input, database, onOneConnection)
  if (onlineSchemaStatements.length > 0) {
    await applyOnlineSchema(onlineSchemaStatements, (sql, params) => database.query(sql, params), {
      eventPrefix: `orca_${service}_postgres_schema`
    })
  }
}

async function applyServiceSchema(
  { service, schemaStatements, migrationOwner, lockTimeoutMs }: StartupSchemaInput,
  database: CloudDatabase,
  onOneConnection: OnOneConnection
): Promise<void> {
  if (!migrationOwner) {
    await applyPostgresSchema(schemaStatements, (statement) => database.query(statement), {
      eventPrefix: `orca_${service}_postgres_schema`,
      // No catalog pre-check: lock timeout cannot prove DDL already exists, so retain bounded retry.
      retryLockTimeout: true
    })
    return
  }
  await onOneConnection((session, transaction) =>
    applyOwnedPostgresSchema({
      session,
      transaction,
      service,
      schemaStatements,
      lockTimeoutMs,
      ...migrationOwner
    })
  )
}
