import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { KnowledgeBinding } from '../../../shared/knowledge/knowledge-binding'
import {
  knowledgeManifestSchema,
  type KnowledgeManifest
} from '../../../shared/knowledge/knowledge-publication'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import SyncDatabase from '../../../main/sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../../main/sqlite/harden-database-files'
import { syncDirectory } from '../../../main/filesystem/durable-file-write'
import { readKnowledgeFile } from './knowledge-files'
import { installKnowledgeChange } from './knowledge-publication-files'
import { KnowledgePublicationJournal } from './knowledge-publication-journal'

async function realDirectory(path: string, create: boolean): Promise<void> {
  try {
    if (create) {
      await mkdir(path, { recursive: true, mode: 0o700 })
      await syncDirectory(dirname(path))
    }
    const info = await lstat(path)
    if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(path)) !== path) {
      throw new Error('Knowledge storage directory must not be linked')
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      throw new Error('Knowledge storage disappeared; it will not be recreated empty', {
        cause: error
      })
    }
    throw error
  }
}

export async function openKnowledgeStoreLocation(
  binding: KnowledgeBinding,
  initial: KnowledgeManifest,
  statePath: string
): Promise<{
  db: SyncDatabase
  journal: KnowledgePublicationJournal
  manifest: KnowledgeManifest
  assertLocation: () => Promise<void>
}> {
  const create = binding.state === 'provisioning'
  await realDirectory(binding.folder, false)
  if (create) {
    await realDirectory(join(binding.folder, 'private'), true)
    await realDirectory(join(binding.folder, 'conversations'), true)
    await installKnowledgeChange(binding.folder, {
      path: 'vault.json',
      beforeHash: null,
      beforeBytesBase64: null,
      bytesBase64: Buffer.from(JSON.stringify(initial)).toString('base64')
    })
    await realDirectory(dirname(statePath), true)
  } else {
    await realDirectory(join(binding.folder, 'private'), false)
    await realDirectory(join(binding.folder, 'conversations'), false)
  }
  const raw = await readKnowledgeFile(binding.folder, 'vault.json', 64 * 1024)
  const manifest = knowledgeManifestSchema.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  )
  if (
    manifest.vaultId !== binding.vaultId ||
    (manifest.generation === 0 && manifest.publicationId !== initial.publicationId)
  ) {
    throw new Error('Knowledge folder identity does not match its configured store')
  }
  let exists = true
  try {
    const info = await lstat(statePath)
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
      throw new Error('Knowledge state must be a regular file')
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error) || !create) {
      throw error
    }
    exists = false
  }
  const db = new SyncDatabase(statePath, { fileMustExist: exists })
  try {
    db.pragma('foreign_keys = ON')
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = FULL')
    const schema = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='knowledge_schema'")
      .get()
    const journal =
      create && !schema
        ? KnowledgePublicationJournal.initialize(db, manifest)
        : new KnowledgePublicationJournal(db)
    // Pending publications may have installed the next manifest already; resume owns that reconciliation.
    if (create) {
      journal.assertCheckpoint(manifest)
    }
    hardenSqliteDatabaseFiles(statePath)
    const folderStamp = await lstat(binding.folder, { bigint: true })
    const databaseStamp = await lstat(statePath, { bigint: true })
    const assertLocation = async () => {
      const folder = await lstat(binding.folder, { bigint: true })
      const database = await lstat(statePath, { bigint: true })
      if (
        !folder.isDirectory() ||
        folder.isSymbolicLink() ||
        folder.dev !== folderStamp.dev ||
        folder.ino !== folderStamp.ino ||
        !database.isFile() ||
        database.nlink !== 1n ||
        database.dev !== databaseStamp.dev ||
        database.ino !== databaseStamp.ino ||
        (await realpath(statePath)) !== statePath
      ) {
        throw new Error(
          'Knowledge storage identity changed or disappeared; recovery review required'
        )
      }
    }
    await assertLocation()
    return { db, journal, manifest, assertLocation }
  } catch (error) {
    db.close()
    throw error
  }
}
