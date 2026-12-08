import {
  KnowledgeMaintenanceState,
  migrateKnowledgeMaintenanceState
} from './knowledge-maintenance-state'
import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync, readFileSync } from 'node:fs'
import { lstat, mkdir, realpath, readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import SyncDatabase from '../../../main/sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../../main/sqlite/harden-database-files'
import { writeOwnerOnlyFileDurable } from '../../../main/filesystem/owner-only-durable-file-write'
import { withFileTransactionLock } from '../../../main/filesystem/file-transaction-lock'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  knowledgeBindingSchema,
  type KnowledgeBinding,
  type KnowledgeConfigureInput
} from '../../../shared/knowledge/knowledge-binding'
import type { KnowledgeManifest } from '../../../shared/knowledge/knowledge-publication'

const SCHEMA = `
CREATE TABLE registry_identity (id TEXT NOT NULL, version INTEGER NOT NULL);
CREATE TABLE stores (vault_id TEXT PRIMARY KEY, folder TEXT NOT NULL UNIQUE, publication_id TEXT NOT NULL, state TEXT NOT NULL);
CREATE TABLE bindings (bot_id TEXT PRIMARY KEY, vault_id TEXT NOT NULL REFERENCES stores(vault_id), revision INTEGER NOT NULL, writes_enabled INTEGER NOT NULL);
CREATE TABLE assignments (sequence INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE, input TEXT NOT NULL, bot_id TEXT NOT NULL, previous_vault TEXT, next_vault TEXT, at TEXT NOT NULL);
CREATE TABLE conversation_grants (vault_id TEXT NOT NULL REFERENCES stores(vault_id), session_key TEXT NOT NULL, access TEXT NOT NULL, PRIMARY KEY(vault_id,session_key));
`

export class KnowledgeRegistry {
  readonly maintenance: KnowledgeMaintenanceState
  private constructor(
    readonly directory: string,
    private readonly db: SyncDatabase,
    private readonly identity: { dev: bigint; ino: bigint; id: string }
  ) {
    this.maintenance = new KnowledgeMaintenanceState(db)
  }

  static async open(directory: string, provision = false): Promise<KnowledgeRegistry | null> {
    return provision
      ? withFileTransactionLock(join(resolve(directory), 'registry.sqlite'), () =>
          KnowledgeRegistry.openUnlocked(directory, true)
        )
      : KnowledgeRegistry.openUnlocked(directory, false)
  }

  private static async openUnlocked(
    directory: string,
    provision: boolean
  ): Promise<KnowledgeRegistry | null> {
    const root = resolve(directory)
    const path = join(root, 'registry.sqlite')
    let exists = true
    try {
      const info = await lstat(path)
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
        throw new Error('Knowledge registry is not a regular file')
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      exists = false
    }
    if (!exists) {
      try {
        await lstat(join(root, 'registry.id'))
        throw new Error('Knowledge registry disappeared; recovery review required')
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          throw error
        }
      }
      if (!provision) {
        return null
      }
      await mkdir(root, { recursive: true, mode: 0o700 })
    }
    if ((await realpath(root)) !== root) {
      throw new Error('Knowledge registry directory must not be linked')
    }
    const db = new SyncDatabase(path, { fileMustExist: exists })
    try {
      db.pragma('foreign_keys = ON')
      db.pragma('journal_mode = WAL')
      db.pragma('synchronous = FULL')
      if (!exists) {
        const identity = randomUUID()
        db.exec('BEGIN IMMEDIATE')
        try {
          db.exec(SCHEMA)
          db.prepare('INSERT INTO registry_identity VALUES (?,1)').run(identity)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        await writeOwnerOnlyFileDurable(join(root, 'registry.id'), identity)
      }
      const identity = db.prepare('SELECT id,version FROM registry_identity').get()
      const sentinelStat = await lstat(join(root, 'registry.id'))
      if (!sentinelStat.isFile() || sentinelStat.isSymbolicLink() || sentinelStat.nlink !== 1) {
        throw new Error('Knowledge registry sentinel is not a regular file')
      }
      const sentinel = await readFile(join(root, 'registry.id'), 'utf8')
      if (!identity || identity.id !== sentinel) {
        throw new Error('Knowledge registry identity mismatch; recovery review required')
      }
      migrateKnowledgeMaintenanceState(db, identity.version)
      hardenSqliteDatabaseFiles(path)
      const stamp = await lstat(path, { bigint: true })
      return new KnowledgeRegistry(root, db, { dev: stamp.dev, ino: stamp.ino, id: sentinel })
    } catch (error) {
      db.close()
      throw error
    }
  }

  assertCurrent(): void {
    const path = join(this.directory, 'registry.sqlite')
    const stamp = lstatSync(path, { bigint: true })
    const sentinel = join(this.directory, 'registry.id')
    const marker = lstatSync(sentinel)
    if (
      !stamp.isFile() ||
      stamp.nlink !== 1n ||
      stamp.dev !== this.identity.dev ||
      stamp.ino !== this.identity.ino ||
      realpathSync(path) !== path ||
      !marker.isFile() ||
      marker.nlink !== 1 ||
      marker.size > 128 ||
      readFileSync(sentinel, 'utf8') !== this.identity.id
    ) {
      throw new Error('Knowledge registry identity changed; recovery review required')
    }
  }

  binding(botId: string): KnowledgeBinding | null {
    const row = this.db
      .prepare(
        'SELECT b.bot_id,b.vault_id,b.revision,b.writes_enabled,s.folder,s.state FROM bindings b JOIN stores s ON s.vault_id=b.vault_id WHERE b.bot_id=?'
      )
      .get(botId)
    return row
      ? knowledgeBindingSchema.parse({
          botId: row.bot_id,
          vaultId: row.vault_id,
          revision: row.revision,
          writesEnabled: row.writes_enabled === 1,
          folder: row.folder,
          state: row.state
        })
      : null
  }

  async configure(
    input: KnowledgeConfigureInput
  ): Promise<{ binding: KnowledgeBinding; manifest: KnowledgeManifest; statePath: string }> {
    if (!isAbsolute(input.folder)) {
      throw new Error('Choose an absolute Knowledge folder on this computer')
    }
    const folder = resolve(input.folder)
    try {
      const info = await lstat(folder)
      if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(folder)) !== folder) {
        throw new Error('Knowledge folder must be a real directory')
      }
    } catch (error) {
      if (!input.create || !isDefinitiveAbsence(error)) {
        throw error
      }
      await mkdir(folder, { recursive: true, mode: 0o700 })
      if ((await realpath(folder)) !== folder) {
        throw new Error('Knowledge folder must not contain symbolic links')
      }
    }
    const encoded = JSON.stringify({ ...input, folder })
    if (!this.db.prepare('SELECT vault_id FROM stores WHERE folder=?').get(folder)) {
      for (const name of ['vault.json', 'private', 'conversations']) {
        try {
          await lstat(join(folder, name))
          throw new Error(
            'Knowledge folder contains unregistered storage; recovery or import review required'
          )
        } catch (error) {
          if (!isDefinitiveAbsence(error)) {
            throw error
          }
        }
      }
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const previousRequest = this.db
        .prepare('SELECT input FROM assignments WHERE request_id=?')
        .get(input.requestId)
      if (previousRequest) {
        if (previousRequest.input !== encoded) {
          throw new Error('Knowledge configuration request ID was reused with different input')
        }
      } else {
        const previous = this.binding(input.botId)
        if ((previous?.revision ?? null) !== input.expectedRevision) {
          throw new Error('Knowledge configuration changed; refresh before saving')
        }
        let store = this.db.prepare('SELECT vault_id FROM stores WHERE folder=?').get(folder)
        if (!store) {
          const vaultId = randomUUID()
          this.db
            .prepare("INSERT INTO stores VALUES (?,?,?,'provisioning')")
            .run(vaultId, folder, randomUUID())
          store = { vault_id: vaultId }
        }
        this.db
          .prepare(
            'INSERT INTO bindings VALUES (?,?,?,?) ON CONFLICT(bot_id) DO UPDATE SET vault_id=excluded.vault_id,revision=excluded.revision,writes_enabled=excluded.writes_enabled'
          )
          .run(
            input.botId,
            store.vault_id,
            (previous?.revision ?? 0) + 1,
            input.writesEnabled ? 1 : 0
          )
        this.db
          .prepare(
            'INSERT INTO assignments(request_id,input,bot_id,previous_vault,next_vault,at) VALUES (?,?,?,?,?,?)'
          )
          .run(
            input.requestId,
            encoded,
            input.botId,
            previous?.vaultId ?? null,
            store.vault_id,
            new Date().toISOString()
          )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    const binding = this.binding(input.botId)
    if (!binding || binding.folder !== folder) {
      throw new Error('Knowledge configuration has since been replaced')
    }
    return { binding, ...this.store(binding.vaultId) }
  }

  store(vaultId: string): { manifest: KnowledgeManifest; statePath: string } {
    const row = this.db.prepare('SELECT publication_id FROM stores WHERE vault_id=?').get(vaultId)
    if (!row || typeof row.publication_id !== 'string') {
      throw new Error('Knowledge store is not registered')
    }
    return {
      manifest: {
        format: 'knowledge-vault-v2',
        vaultId,
        generation: 0,
        publicationId: row.publication_id
      },
      statePath: join(this.directory, 'stores', vaultId, 'state.sqlite')
    }
  }

  ready(vaultId: string): void {
    this.db
      .prepare("UPDATE stores SET state='ready' WHERE vault_id=? AND state='provisioning'")
      .run(vaultId)
  }

  grant(vaultId: string, sessionKey: string): 'read' | 'read-and-save' | null {
    const matches = this.db
      .prepare('SELECT session_key,access FROM conversation_grants WHERE vault_id=?')
      .all(vaultId)
      .filter(
        (row) =>
          typeof row.session_key === 'string' &&
          (sessionKey === row.session_key || sessionKey.startsWith(`${row.session_key}:`))
      )
      .sort((a, b) => String(b.session_key).length - String(a.session_key).length)
    const access = matches[0]?.access
    if (access !== undefined && access !== 'read' && access !== 'read-and-save') {
      throw new Error('Invalid Knowledge conversation grant')
    }
    return access ?? null
  }

  close(): void {
    this.db.close()
  }
}
