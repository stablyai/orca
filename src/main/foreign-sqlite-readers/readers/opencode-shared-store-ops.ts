import { existsSync, rmSync } from 'node:fs'
import SyncDatabase from '../../sqlite/sync-database'
import { tableExists } from '../../opencode-usage/schema-helpers'
import { writeSecureFile } from '../../../shared/secure-storage/secure-file'
import {
  captureDataAccountCredentials,
  readValidatedOpenCodeCredentials,
  requireRegularFile,
  type OpenCodeCapturedCredential
} from '../../managed-data-accounts/credential-capture'

const SQLITE_BUSY_MS = 5000

export type OpenCodeRegistryWrite = { path: string; nextContent: string; prevContent?: string }
type IdMapping = { integrations: readonly string[]; credentialIds: readonly string[] }

export type OpenCodeSharedStoreOp =
  | {
      op: 'import'
      dbPath: string
      rows: readonly OpenCodeCapturedCredential[]
      ownedIds: readonly string[]
      registryWrite?: OpenCodeRegistryWrite
    }
  | ({ op: 'activate'; dbPath: string; registryWrite?: OpenCodeRegistryWrite } & IdMapping)
  | { op: 'delete'; dbPath: string; ids: readonly string[] }
  | ({ op: 'reconcile'; legacyDbPath: string; sharedDbPath: string } & IdMapping)
  | { op: 'readLegacy'; legacyDbPath: string; allowConversations?: boolean }
  | { op: 'snapshot'; sourceDataHome: string; destinationDataHome: string }

function withDbTx<T>(dbPath: string, fn: (db: SyncDatabase) => T, reg?: OpenCodeRegistryWrite): T {
  const db = new SyncDatabase(dbPath, { fileMustExist: true, timeout: SQLITE_BUSY_MS })
  let wroteReg = false
  try {
    if (!tableExists(db, 'credential')) {
      throw new Error('Shared OpenCode database is missing the credential table.')
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const res = fn(db)
      if (reg) {
        if (
          !writeSecureFile(reg.path, reg.nextContent, {
            durable: true,
            ownerOnly: true,
            onPublished: () => {
              wroteReg = true
            }
          })
        ) {
          throw new Error('Could not restrict account metadata permissions.')
        }
      }
      db.exec('COMMIT')
      return res
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      if (wroteReg && reg) {
        try {
          if (reg.prevContent !== undefined) {
            writeSecureFile(reg.path, reg.prevContent, { durable: true })
          } else {
            rmSync(reg.path, { force: true })
          }
        } catch {}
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
  if (req.op === 'snapshot') {
    const rows: OpenCodeCapturedCredential[] = []
    await captureDataAccountCredentials(
      'opencode',
      req.sourceDataHome,
      req.destinationDataHome,
      rows
    )
    return rows
  }
  if (req.op === 'import') {
    const owned = new Set(req.ownedIds)
    if (req.rows.some((r) => owned.has(r.id))) {
      throw new Error('OpenCode credential ID collides with another saved account.')
    }
    withDbTx(
      req.dbPath,
      (db) => {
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
      },
      req.registryWrite
    )
    return null
  }
  if (req.op === 'activate') {
    const pairs = req.integrations.map((intId, i) => [req.credentialIds[i], intId] as const)
    withDbTx(
      req.dbPath,
      (db) => {
        const q = db.prepare('SELECT integration_id FROM credential WHERE id = ?')
        if (pairs.some(([id, intId]) => q.get(id)?.integration_id !== intId)) {
          throw new Error('Selected OpenCode credential is missing from shared storage.')
        }
        const clear = db.prepare('UPDATE credential SET active = 0 WHERE integration_id = ?')
        const act = db.prepare(
          'UPDATE credential SET active = 1 WHERE id = ? AND integration_id = ?'
        )
        for (const [id, intId] of pairs) {
          clear.run(intId)
          if (act.run(id, intId).changes !== 1) {
            throw new Error('Could not activate selected OpenCode credential.')
          }
        }
      },
      req.registryWrite
    )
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
  if (req.op === 'reconcile') {
    if (!existsSync(req.legacyDbPath) || !existsSync(req.sharedDbPath)) {
      return null
    }
    const legMap = readCredMap(req.legacyDbPath, req.credentialIds)
    const shMap = readCredMap(req.sharedDbPath, req.credentialIds)
    if (!legMap || !shMap) {
      return null
    }
    const upd =
      'UPDATE credential SET value = ?, time_updated = ? WHERE id = ? AND integration_id = ? AND time_updated < ?'
    const toShared: [string, number, string, string, number][] = []
    const toLegacy: [string, number, string, string, number][] = []
    req.integrations.forEach((intId, i) => {
      const id = req.credentialIds[i]
      const leg = legMap.get(id)
      const sh = shMap.get(id)
      if (
        !leg ||
        !sh ||
        leg.integration_id !== intId ||
        sh.integration_id !== intId ||
        leg.value === sh.value
      ) {
        return
      }
      const lAt = Number(leg.time_updated) || 0
      const sAt = Number(sh.time_updated) || 0
      if (lAt === sAt) {
        throw new Error('Ambiguous OpenCode credential conflict between legacy and shared storage.')
      }
      const newer = Math.max(lAt, sAt)
      ;(lAt > sAt ? toShared : toLegacy).push([
        String(lAt > sAt ? leg.value : sh.value),
        newer,
        id,
        intId,
        newer
      ])
    })
    for (const [path, list] of [
      [req.sharedDbPath, toShared] as const,
      [req.legacyDbPath, toLegacy] as const
    ]) {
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
    return readValidatedOpenCodeCredentials(db, req.allowConversations ?? true)
  } finally {
    db.close()
  }
}
