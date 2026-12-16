import type * as NodeFs from 'node:fs'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { createChromiumCookieTestDatabase } from '../browser-cookie-import-test-database'
import {
  applyPendingBrowserCookieImports,
  clearPendingBrowserCookieImport
} from './browser-session-cookie-staging'

let userData: string
let locked: string | null = null
vi.mock('electron', () => ({ app: { getPath: () => userData } }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  const checkLock = (path: unknown): void => {
    if (path === locked) {
      throw Object.assign(new Error('File in use'), { code: 'EBUSY' })
    }
  }
  return {
    ...fs,
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      checkLock(args[0])
      fs.renameSync(...args)
    },
    unlinkSync: (path: Parameters<typeof fs.unlinkSync>[0]) => {
      checkLock(path)
      fs.unlinkSync(path)
    }
  }
})

it('never replays an applied stage after sign-out while Windows blocks its cleanup', () => {
  userData = mkdtempSync(join(tmpdir(), 'orca-cookie-stage-'))
  try {
    const target = {
      resolveMetadataPath: () => join(userData, 'meta.json'),
      defaultPartition: 'persist:test',
      activeOrcaProfileId: 'local'
    }
    const staged = join(userData, 'staged')
    const db = createChromiumCookieTestDatabase(staged, [{ name: 'sid', value: 'first' }])
    db.exec(`CREATE TABLE orca_cookie_import_scope (domain TEXT, format_version INTEGER);
      INSERT INTO orca_cookie_import_scope VALUES ('example.com', 1)`)
    db.close()
    writeFileSync(target.resolveMetadataPath(), JSON.stringify({ pendingCookieDbPath: staged }))
    locked = staged
    applyPendingBrowserCookieImports(target)
    expect(existsSync(staged)).toBe(true)
    const livePath = join(userData, 'Partitions', 'test', 'Cookies')
    const live = new DatabaseSync(livePath)
    expect(live.prepare('DELETE FROM cookies').run().changes).toBe(1)
    live.close()

    clearPendingBrowserCookieImport({ ...target, partition: target.defaultPartition })
    applyPendingBrowserCookieImports(target)
    locked = null
    applyPendingBrowserCookieImports(target)
    expect(existsSync(staged)).toBe(false)
    const reopened = new DatabaseSync(livePath)
    expect(reopened.prepare('SELECT name FROM cookies').all()).toEqual([])
    reopened.close()
  } finally {
    locked = null
    rmSync(userData, { recursive: true, force: true })
  }
})
