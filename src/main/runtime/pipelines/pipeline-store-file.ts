import { chmodSync, closeSync, existsSync, lstatSync, openSync } from 'node:fs'
import Database from '../../sqlite/sync-database'

export function assertPipelineV2SchemaSupported(db: Database.Database): void {
  if (
    !db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get('pipeline_schema')
  ) {
    return
  }
  for (const [component, version] of [
    ['pipelines-v2', 3],
    ['pipelines-v2-library', 2],
    ['pipelines-v2-requests', 1],
    ['pipelines-v2-decisions', 1]
  ] as const) {
    const row = db.prepare('SELECT version FROM pipeline_schema WHERE component=?').get(component)
    if (
      row &&
      row.version !== version &&
      !(component === 'pipelines-v2' && row.version === 2) &&
      !(component === 'pipelines-v2-library' && row.version === 1)
    ) {
      throw new Error('pipeline_schema_unsupported')
    }
  }
}

function preparePipelineStoreFile(file: string): void {
  if (file === ':memory:') {
    return
  }
  if (!existsSync(file)) {
    closeSync(openSync(file, 'wx', 0o600))
  }
  const stat = lstatSync(file)
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) ||
    (process.getuid && stat.uid !== process.getuid())
  ) {
    throw new Error('pipeline_store_permissions')
  }
}

export function openPipelineStoreFile(file: string): Database.Database {
  preparePipelineStoreFile(file)
  const db = new Database(file)
  try {
    assertPipelineV2SchemaSupported(db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function restrictPipelineStoreSidecars(file: string): void {
  if (file !== ':memory:') {
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(file + suffix)) {
        chmodSync(file + suffix, 0o600)
      }
    }
  }
}
