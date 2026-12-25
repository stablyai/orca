import { existsSync } from 'node:fs'
import { decodeAntigravityContextSnapshot } from '../../antigravity/context-usage/antigravity-context-snapshot'
import SyncDatabase from '../../sqlite/sync-database'
import type { AntigravityContextRead } from '../antigravity-context-result'

export function readAntigravityContext(dbPath: string): AntigravityContextRead {
  try {
    if (existsSync(`${dbPath}.migrating`)) {
      return { status: 'unavailable' }
    }
    if (!existsSync(dbPath)) {
      return { status: 'unavailable', missing: true }
    }
    const db = new SyncDatabase(dbPath, { foreignReadOnly: true, fileMustExist: true, timeout: 50 })
    try {
      const row = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT 1').get()
      if (!row) {
        return { status: 'unavailable' }
      }
      return typeof row === 'object' && 'data' in row && row.data instanceof Uint8Array
        ? decodeAntigravityContextSnapshot(row.data)
        : { status: 'drift' }
    } finally {
      db.close()
    }
  } catch {
    return { status: 'unavailable' }
  }
}
