import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import {
  readImportLedger,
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
  private readonly db: DatabaseSync

  constructor(
    stateDir: string,
    private readonly legacyPath: string
  ) {
    this.db = new DatabaseSync(join(stateDir, 'import-progress.sqlite'))
    try {
      this.db.exec(SCHEMA)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  async read(sourceKey: string): Promise<ImportLedger> {
    const state = this.db.prepare('SELECT recovered FROM state WHERE id = 1').get()
    if (!state) {
      const legacy = await readImportLedger(this.legacyPath)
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
      return legacy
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
    for (const { name } of this.db
      .prepare('SELECT name FROM handled WHERE source = ?')
      .iterate(sourceKey)) {
      if (typeof name === 'string') {
        source.handled.push(name)
      }
    }
    for (const { name, mtime } of this.db
      .prepare('SELECT name, mtime FROM folders WHERE source = ?')
      .iterate(sourceKey)) {
      if (typeof name === 'string') {
        source.folders[name] = typeof mtime === 'string' ? { mtimeNs: mtime } : {}
      }
    }
    return ledger
  }

  async write(checkpoint: ImportLedgerCheckpoint): Promise<void> {
    this.transaction(() => this.writeChanges(checkpoint))
  }

  close(): void {
    this.db.close()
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
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
