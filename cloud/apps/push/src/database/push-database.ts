import {
  openCloudDatabase,
  openInMemoryCloudDatabase,
  type CloudDatabase,
  type OpenCloudDatabaseInput
} from '@orca-cloud/cloud-database/cloud-database'
import { POSTGRES_QUEUE_HEAD_SCHEMA, SQLITE_QUEUE_HEAD_SCHEMA } from './durable-push-schema.js'
import { pushSchemaStatements } from './push-schema.js'

export async function openPushDatabase(
  input: Omit<OpenCloudDatabaseInput, 'service' | 'schemaStatements' | 'onlineSchemaStatements'>
): Promise<CloudDatabase> {
  return await openCloudDatabase({
    // Skip the receipt column lock on PostgreSQL after the first gateway migrates.
    migrationOwner: {},
    ...input,
    service: 'push',
    schemaStatements: input.databaseUrl
      ? pushSchemaStatements()
      : [...pushSchemaStatements(), ...SQLITE_QUEUE_HEAD_SCHEMA],
    onlineSchemaStatements: POSTGRES_QUEUE_HEAD_SCHEMA
  })
}

export async function openInMemoryPushDatabase(): Promise<CloudDatabase> {
  return await openInMemoryCloudDatabase([...pushSchemaStatements(), ...SQLITE_QUEUE_HEAD_SCHEMA])
}
