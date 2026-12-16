import type * as NodeFs from 'node:fs'
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
let lockCode = 'EBUSY'
let blockedCopy: string | null = null
vi.mock('electron', () => ({ app: { getPath: () => userData } }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  return {
    ...fs,
    copyFileSync: (...args: Parameters<typeof fs.copyFileSync>) => {
      if (args[0] === blockedCopy) {
        throw Object.assign(new Error('WAL locked'), { code: 'EBUSY' })
      }
      fs.copyFileSync(...args)
    },
    unlinkSync: (path: Parameters<typeof fs.unlinkSync>[0]) => {
      if (path === locked) {
        throw Object.assign(new Error('File in use'), { code: lockCode })
      }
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

    vi.stubGlobal('process', { ...process, platform: 'win32' })
    const clearTarget = { ...target, partition: target.defaultPartition }
    for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
      lockCode = code
      clearPendingBrowserCookieImport(clearTarget)
      expect(() =>
        clearPendingBrowserCookieImport({ ...clearTarget, requireCleanup: true })
      ).toThrow('File in use')
    }
    applyPendingBrowserCookieImports(target)
    locked = null
    applyPendingBrowserCookieImports(target)
    expect(existsSync(staged)).toBe(false)
    const reopened = new DatabaseSync(livePath)
    expect(reopened.prepare('SELECT name FROM cookies').all()).toEqual([])
    reopened.close()
  } finally {
    vi.unstubAllGlobals()
    lockCode = 'EBUSY'
    locked = null
    rmSync(userData, { recursive: true, force: true })
  }
})

it('keeps a scoped stage replayable when its uncheckpointed WAL cannot be copied', () => {
  userData = mkdtempSync(join(tmpdir(), 'orca-cookie-wal-'))
  try {
    const target = {
      resolveMetadataPath: () => join(userData, 'meta.json'),
      defaultPartition: 'persist:test',
      activeOrcaProfileId: 'local'
    }
    const source = join(userData, 'source')
    const staged = join(userData, 'staged')
    const db = createChromiumCookieTestDatabase(source, [{ name: 'sid', value: 'login' }], {
      journalMode: 'wal'
    })
    try {
      db.exec(`CREATE TABLE orca_cookie_import_scope (domain TEXT, format_version INTEGER);
        INSERT INTO orca_cookie_import_scope VALUES ('example.com', 1)`)
      copyFileSync(source, staged)
      copyFileSync(`${source}-wal`, `${staged}-wal`)
    } finally {
      db.close()
    }
    writeFileSync(target.resolveMetadataPath(), JSON.stringify({ pendingCookieDbPath: staged }))
    const livePath = join(userData, 'Partitions', 'test', 'Cookies')
    blockedCopy = `${staged}-wal`
    applyPendingBrowserCookieImports(target)
    expect(existsSync(staged)).toBe(true)
    expect(existsSync(livePath)).toBe(false)

    blockedCopy = null
    applyPendingBrowserCookieImports(target)
    const live = new DatabaseSync(livePath, { readOnly: true })
    try {
      expect(live.prepare('SELECT value FROM cookies').all()).toEqual([{ value: 'login' }])
      expect(existsSync(staged)).toBe(false)
    } finally {
      live.close()
    }
  } finally {
    blockedCopy = null
    rmSync(userData, { recursive: true, force: true })
  }
})
