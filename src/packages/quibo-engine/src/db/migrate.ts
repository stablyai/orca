import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { EngineError, type Queryable } from '../contracts'

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'migrations')

type Migration = { version: number; name: string; file: string }

async function listMigrations(): Promise<Migration[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((file) => file.endsWith('.sql'))
  const migrations = files
    .map((name) => ({
      version: Number.parseInt(name, 10),
      name,
      file: path.join(MIGRATIONS_DIR, name)
    }))
    .sort((a, b) => a.version - b.version)
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(`Migration ${migration.name} must be number ${index + 1}`)
    }
  })
  return migrations
}

export async function readSchemaVersion(db: Queryable): Promise<number> {
  const [table] = await db.query(`SELECT to_regclass('schema_migrations') IS NOT NULL AS found`)
  if (!table?.found) {
    return 0
  }
  const [row] = await db.query<{ version: number }>(
    'SELECT coalesce(max(version), 0) AS version FROM schema_migrations'
  )
  return row?.version ?? 0
}

/** Must run inside one transaction: the lock and every migration end together. */
export async function runMigrations(tx: Queryable): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext('quibo-engine:migrate'))`)
  const migrations = await listMigrations()
  const current = await readSchemaVersion(tx)
  if (current > migrations.length) {
    throw new EngineError(
      'update-required',
      `The database schema (version ${current}) is newer than this Quibo (${migrations.length}): update Quibo`
    )
  }
  if (current === migrations.length) {
    // A member login may not create anything, even a table that exists.
    return
  }
  await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version integer PRIMARY KEY,
    name text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`)
  for (const migration of migrations.slice(current)) {
    await tx.query(await readFile(migration.file, 'utf8'))
    await tx.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [
      migration.version,
      migration.name
    ])
  }
}
