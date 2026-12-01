import { randomUUID } from 'node:crypto'
import { access, rename, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { setImmediate as nextIoTurn } from 'node:timers/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { isSqliteCorruption } from '../../../sqlite/sqlite-read-failure'
import {
  readImportLedger,
  ImportLedgerMembershipError,
  type ImportLedger,
  type ImportLedgerCheckpoint,
  type ImportLedgerStorage
} from '../import/codex-history-import-ledger'

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), recovered INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sources (key TEXT PRIMARY KEY, identity TEXT NOT NULL, seeding INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS handled (source TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (source, name));
  CREATE TABLE IF NOT EXISTS folders (
    source TEXT NOT NULL, name TEXT NOT NULL, mtime TEXT, PRIMARY KEY (source, name)
  );
`

/** Stores the changed rows at each checkpoint while keeping the guest's handled names durable. */
export class WslCodexHistoryImportLedger implements ImportLedgerStorage {
  private constructor(
    private db: DatabaseSync,
    private readonly path: string,
    private readonly legacyPath: string
  ) {}

  static async open(stateDir: string, legacyPath: string): Promise<WslCodexHistoryImportLedger> {
    const path = join(stateDir, 'import-progress.sqlite')
    return new WslCodexHistoryImportLedger(await openProgressDatabase(path), path, legacyPath)
  }

  async read(sourceKey: string): Promise<ImportLedger> {
    try {
      return await this.readSource(sourceKey)
    } catch (error) {
      if (!isSqliteCorruption(error)) {
        throw error
      }
      this.db.close()
      await quarantineProgressDatabase(this.path)
      this.db = await openProgressDatabase(this.path)
      return this.readSource(sourceKey)
    }
  }

  private async readSource(sourceKey: string): Promise<ImportLedger> {
    const state = this.db.prepare('SELECT recovered FROM state WHERE id = 1').get()
    if (!state) {
      const initialized = await access(`${this.path}.initialized`).then(
        () => true,
        (error: unknown) => {
          if (isDefinitiveAbsence(error)) {
            return false
          }
          throw error
        }
      )
      const legacy: ImportLedger = initialized
        ? { version: 1, sources: {}, recovered: true }
        : await readImportLedger(this.legacyPath)
      this.transaction(() => {
        for (const [sourceKey, source] of Object.entries(legacy.sources)) {
          this.writeChanges({
            sourceKey,
            source,
            handledOffset: 0,
            changedFolders: new Set(Object.keys(source.folders)),
            resetFolders: false
          })
        }
        this.db.prepare('INSERT INTO state VALUES (1, ?)').run(legacy.recovered ? 1 : 0)
      })
      await writeFile(`${this.path}.initialized`, '')
      return this.readSource(sourceKey)
    }
    const ledger: ImportLedger = {
      version: 1,
      sources: {},
      ...(state.recovered === 1 && { recovered: true })
    }
    const row = this.db
      .prepare('SELECT identity, seeding FROM sources WHERE key = ?')
      .get(sourceKey)
    if (typeof row?.identity !== 'string') {
      return ledger
    }
    const source: ImportLedger['sources'][string] = {
      identity: row.identity,
      handled: [],
      folders: {},
      ...(row.seeding === 1 && { seeding: true })
    }
    ledger.sources[sourceKey] = source
    for (const { name, mtime } of this.db
      .prepare('SELECT name, mtime FROM folders WHERE source = ?')
      .iterate(sourceKey)) {
      if (typeof name === 'string') {
        source.folders[name] = typeof mtime === 'string' ? { mtimeNs: mtime } : {}
      }
    }
    return ledger
  }

  async findHandled(
    sourceKey: string,
    names: Iterable<string>,
    signal?: AbortSignal
  ): Promise<ReadonlySet<string>> {
    try {
      const found = new Set<string>()
      const lookup = this.db.prepare('SELECT 1 FROM handled WHERE source = ? AND name = ?')
      let count = 0
      for (const name of names) {
        if (lookup.get(sourceKey, name)) {
          found.add(name)
        }
        if (++count % 256 === 0) {
          await nextIoTurn()
          if (signal?.aborted) {
            break
          }
        }
      }
      return found
    } catch (cause) {
      if (isSqliteCorruption(cause)) {
        this.close()
        await quarantineProgressDatabase(this.path).catch((quarantineFailure: unknown) => {
          throw new ImportLedgerMembershipError('Could not quarantine Codex history progress', {
            cause: quarantineFailure
          })
        })
      }
      throw new ImportLedgerMembershipError('Could not check Codex history progress', { cause })
    }
  }

  async write(checkpoint: ImportLedgerCheckpoint): Promise<void> {
    try {
      this.transaction(() => this.writeChanges(checkpoint))
    } catch (error) {
      if (isSqliteCorruption(error)) {
        this.close()
        await quarantineProgressDatabase(this.path)
      }
      throw error
    }
  }

  close(): void {
    if (this.db.isOpen) {
      this.db.close()
    }
  }

  private writeChanges({
    sourceKey,
    source,
    handledOffset,
    changedFolders,
    resetFolders
  }: ImportLedgerCheckpoint): void {
    this.db
      .prepare('INSERT OR REPLACE INTO sources VALUES (?, ?, ?)')
      .run(sourceKey, source.identity, source.seeding ? 1 : 0)
    const handled = this.db.prepare('INSERT OR IGNORE INTO handled VALUES (?, ?)')
    for (let index = handledOffset; index < source.handled.length; index += 1) {
      handled.run(sourceKey, source.handled[index])
    }
    if (resetFolders) {
      this.db.prepare('DELETE FROM folders WHERE source = ?').run(sourceKey)
    }
    const folder = this.db.prepare('INSERT OR REPLACE INTO folders VALUES (?, ?, ?)')
    for (const name of changedFolders) {
      folder.run(sourceKey, name, source.folders[name]?.mtimeNs ?? null)
    }
  }

  private transaction(job: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      job()
      this.db.exec('COMMIT')
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      throw error
    }
  }
}

async function openProgressDatabase(path: string): Promise<DatabaseSync> {
  const open = (): DatabaseSync => {
    const db = new DatabaseSync(path)
    try {
      db.exec(SCHEMA)
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }
  try {
    return open()
  } catch (error) {
    if (!isSqliteCorruption(error)) {
      throw error
    }
    await quarantineProgressDatabase(path)
    return open()
  }
}

async function quarantineProgressDatabase(path: string): Promise<void> {
  // Do not reuse an older JSON snapshot after losing newer records of deleted conversations.
  await writeFile(`${path}.initialized`, '')
  const damaged = `${path}.corrupt-${randomUUID()}`
  for (const suffix of ['-journal', '-wal', '-shm', '']) {
    await rename(`${path}${suffix}`, `${damaged}${suffix}`).catch((error: unknown) => {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    })
  }
}
