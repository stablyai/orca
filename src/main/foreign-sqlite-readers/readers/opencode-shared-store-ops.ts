import { existsSync, rmSync } from 'node:fs'
import SyncDatabase from '../../sqlite/sync-database'
import { tableExists } from '../../opencode-usage/schema-helpers'
import { writeSecureFile } from '../../../shared/secure-storage/secure-file'
import {
  readValidatedOpenCodeCredentials,
  requireRegularFile,
  type OpenCodeCapturedCredential
} from '../../managed-data-accounts/credential-capture'

const SQLITE_BUSY_MS = 5000

export type OpenCodeSharedStoreOp =
  | {
      op: 'import'
      dbPath: string
      rows: readonly OpenCodeCapturedCredential[]
      ownedIds: readonly string[]
    }
  | {
      op: 'activate'
      dbPath: string
      integrations: readonly string[]
      credentialIds: readonly string[]
    }
  | { op: 'delete'; dbPath: string; ids: readonly string[] }
  | { op: 'verify'; dbPath: string; rows: readonly OpenCodeCapturedCredential[] }
  | {
      op: 'reconcile'
      legacyDbPath: string
      sharedDbPath: string
      integrations: readonly string[]
      credentialIds: readonly string[]
    }
  | { op: 'readLegacy'; legacyDbPath: string; allowConversations?: boolean; destDbPath?: string }

function withDbTx<T>(dbPath: string, fn: (db: SyncDatabase) => T): T {
  const db = new SyncDatabase(dbPath, { fileMustExist: true, timeout: SQLITE_BUSY_MS })
  try {
    if (!tableExists(db, 'credential')) {
      throw new Error('Shared OpenCode database is missing the credential table.')
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const res = fn(db)
      db.exec('COMMIT')
      return res
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* ignore */
      }
      throw error
    }
  } finally {
    db.close()
  }
}

function readCredMap(dbPath: string, ids: readonly string[]) {
  const db = new SyncDatabase(dbPath, {
    readonly: true,
    fileMustExist: true,
    timeout: SQLITE_BUSY_MS
  })
  try {
    if (!tableExists(db, 'credential')) {
      return null
    }
    const sel = db.prepare(
      'SELECT integration_id, value, time_updated FROM credential WHERE id = ?'
    )
    return new Map(ids.map((id) => [id, sel.get(id)] as const))
  } finally {
    db.close()
  }
}

export async function runOpenCodeSharedStoreOp(
  req: OpenCodeSharedStoreOp
): Promise<OpenCodeCapturedCredential[] | null> {
  if (req.op === 'import') {
    const owned = new Set(req.ownedIds)
    if (req.rows.some((r) => owned.has(r.id))) {
      throw new Error('OpenCode credential ID collides with another saved account.')
    }
    withDbTx(req.dbPath, (db) => {
      const clear = db.prepare('UPDATE credential SET active = 0 WHERE integration_id = ?')
      const del = db.prepare('DELETE FROM credential WHERE id = ?')
      const ins = db.prepare(
        'INSERT INTO credential (id, integration_id, label, value, connector_id, method_id, active, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)'
      )
      for (const r of req.rows) {
        del.run(r.id)
        clear.run(r.integrationId)
        ins.run(
          r.id,
          r.integrationId,
          r.label,
          r.value,
          r.connectorId,
          r.methodId,
          r.timeCreated,
          r.timeUpdated
        )
      }
    })
    return null
  }
  if (req.op === 'activate') {
    withDbTx(req.dbPath, (db) => {
      const verify = db.prepare('SELECT integration_id FROM credential WHERE id = ?')
      const clear = db.prepare('UPDATE credential SET active = 0 WHERE integration_id = ?')
      const act = db.prepare('UPDATE credential SET active = 1 WHERE id = ? AND integration_id = ?')
      if (
        req.integrations.some(
          (intId, i) => verify.get(req.credentialIds[i])?.integration_id !== intId
        )
      ) {
        throw new Error('Selected OpenCode credential is missing from shared storage.')
      }
      req.integrations.forEach((intId, i) => {
        clear.run(intId)
        if (act.run(req.credentialIds[i], intId).changes !== 1) {
          throw new Error('Could not activate selected OpenCode credential.')
        }
      })
    })
    return null
  }
  if (req.op === 'delete') {
    if (req.ids.length && existsSync(req.dbPath)) {
      withDbTx(req.dbPath, (db) => {
        const del = db.prepare('DELETE FROM credential WHERE id = ?')
        req.ids.forEach((id) => del.run(id))
      })
    }
    return null
  }
  if (req.op === 'verify') {
    withDbTx(req.dbPath, (db) => {
      const q = db.prepare('SELECT integration_id FROM credential WHERE id = ?')
      if (req.rows.some((r) => q.get(r.id)?.integration_id !== r.integrationId)) {
        throw new Error('Initialized shared OpenCode database did not verify imported credentials.')
      }
    })
    return null
  }
  if (req.op === 'reconcile') {
    if (!existsSync(req.legacyDbPath) || !existsSync(req.sharedDbPath)) {
      return null
    }
    const [legMap, shMap] = [
      readCredMap(req.legacyDbPath, req.credentialIds),
      readCredMap(req.sharedDbPath, req.credentialIds)
    ]
    if (!legMap || !shMap) {
      return null
    }
    const upd =
      'UPDATE credential SET value = ?, time_updated = ? WHERE id = ? AND integration_id = ? AND time_updated < ?'
    const updates: [string, [string, number, string, string, number][]][] = [
      [req.sharedDbPath, []],
      [req.legacyDbPath, []]
    ]
    req.integrations.forEach((intId, i) => {
      const id = req.credentialIds[i]
      const [leg, sh] = [legMap.get(id), shMap.get(id)]
      if (
        !leg ||
        !sh ||
        leg.integration_id !== intId ||
        sh.integration_id !== intId ||
        leg.value === sh.value
      ) {
        return
      }
      const [lAt, sAt] = [Number(leg.time_updated) || 0, Number(sh.time_updated) || 0]
      if (lAt === sAt) {
        throw new Error('Ambiguous OpenCode credential conflict between legacy and shared storage.')
      }
      const newer = Math.max(lAt, sAt)
      updates[lAt > sAt ? 0 : 1][1].push([
        String(lAt > sAt ? leg.value : sh.value),
        newer,
        id,
        intId,
        newer
      ])
    })
    for (const [path, list] of updates) {
      if (list.length) {
        withDbTx(path, (db) => list.forEach((p) => db.prepare(upd).run(...p)))
      }
    }
    return null
  }
  requireRegularFile(req.legacyDbPath)
  const db = new SyncDatabase(req.legacyDbPath, {
    readonly: true,
    fileMustExist: true,
    timeout: 1500
  })
  try {
    const rows = readValidatedOpenCodeCredentials(db, req.allowConversations ?? true)
    if (!req.destDbPath) {
      return rows
    }
    let created = false
    try {
      created = true
      if (!writeSecureFile(req.destDbPath, '')) {
        throw new Error('Could not restrict OpenCode credential file permissions.')
      }
      await db.backup(req.destDbPath)
      requireRegularFile(req.destDbPath)
      const snap = new SyncDatabase(req.destDbPath, { readonly: true, fileMustExist: true })
      try {
        return readValidatedOpenCodeCredentials(snap, req.allowConversations ?? true)
      } finally {
        snap.close()
      }
    } catch (error) {
      if (created) {
        for (const p of [req.destDbPath, `${req.destDbPath}-wal`, `${req.destDbPath}-shm`]) {
          rmSync(p, { force: true })
        }
      }
      throw error
    }
  } finally {
    db.close()
  }
}
