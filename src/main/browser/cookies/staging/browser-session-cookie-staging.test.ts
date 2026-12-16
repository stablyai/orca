import type * as NodeFs from 'node:fs'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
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
let concurrentCreate: string | null = null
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
    linkSync: (...args: Parameters<typeof fs.linkSync>) => {
      if (args[1] === concurrentCreate) {
        fs.writeFileSync(args[1], 'other live database', { flag: 'wx' })
      }
      fs.linkSync(...args)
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
      tempRoot: userData,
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

it.each([false, true])(
  'retries WAL copy failures only before the stage expires (expired=%s)',
  (expired) => {
    userData = mkdtempSync(join(tmpdir(), 'orca-cookie-wal-'))
    try {
      const target = {
        resolveMetadataPath: () => join(userData, 'meta.json'),
        defaultPartition: 'persist:test',
        tempRoot: userData,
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
      if (expired) {
        utimesSync(staged, 1, 1)
        locked = staged
      }
      applyPendingBrowserCookieImports(target)
      expect(existsSync(staged)).toBe(true)
      expect(existsSync(livePath)).toBe(false)

      blockedCopy = null
      locked = null
      if (expired) {
        expect(
          JSON.parse(readFileSync(target.resolveMetadataPath(), 'utf8')).pendingCookieImports
        ).toEqual({
          'persist:test': { format: 'consumed', path: staged }
        })
        applyPendingBrowserCookieImports(target)
        expect(existsSync(livePath)).toBe(false)
        expect(existsSync(staged)).toBe(false)
        return
      }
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
      locked = null
      rmSync(userData, { recursive: true, force: true })
    }
  }
)

it('leaves live sidecars and a concurrently created database untouched', () => {
  userData = mkdtempSync(join(tmpdir(), 'orca-cookie-exclusive-'))
  try {
    const target = {
      resolveMetadataPath: () => join(userData, 'meta.json'),
      defaultPartition: 'persist:test',
      tempRoot: userData,
      activeOrcaProfileId: 'local'
    }
    const staged = join(userData, 'staged')
    const db = createChromiumCookieTestDatabase(staged, [{ name: 'sid', value: 'first' }])
    db.exec(`CREATE TABLE orca_cookie_import_scope (domain TEXT, format_version INTEGER);
      INSERT INTO orca_cookie_import_scope VALUES ('example.com', 1)`)
    db.close()
    writeFileSync(target.resolveMetadataPath(), JSON.stringify({ pendingCookieDbPath: staged }))
    const live = join(userData, 'Partitions', 'test', 'Cookies')
    mkdirSync(join(userData, 'Partitions', 'test'), { recursive: true })
    writeFileSync(`${live}-wal`, 'live WAL')
    applyPendingBrowserCookieImports(target)
    expect(readFileSync(`${live}-wal`, 'utf8')).toEqual('live WAL')
    expect(existsSync(live)).toBe(false)
    rmSync(`${live}-wal`)
    concurrentCreate = live
    applyPendingBrowserCookieImports(target)
    expect(readFileSync(live, 'utf8')).toEqual('other live database')
    expect(existsSync(staged)).toBe(true)
    applyPendingBrowserCookieImports(target)
    expect(existsSync(staged)).toBe(false)
    expect(readFileSync(live, 'utf8')).toEqual('other live database')
  } finally {
    concurrentCreate = null
    rmSync(userData, { recursive: true, force: true })
  }
})

it('defers rollback journals and consumes the stage before a clear can be interrupted', () => {
  userData = mkdtempSync(join(tmpdir(), 'orca-cookie-journal-'))
  try {
    const target = {
      resolveMetadataPath: () => join(userData, 'meta.json'),
      defaultPartition: 'persist:test',
      tempRoot: userData,
      activeOrcaProfileId: 'local'
    }
    const staged = join(userData, 'staged')
    const db = createChromiumCookieTestDatabase(staged, [{ name: 'sid', value: 'login' }])
    db.exec(`CREATE TABLE orca_cookie_import_scope (domain TEXT, format_version INTEGER);
      INSERT INTO orca_cookie_import_scope VALUES ('example.com', 1)`)
    db.close()
    writeFileSync(`${staged}-journal`, 'pending rollback')
    writeFileSync(target.resolveMetadataPath(), JSON.stringify({ pendingCookieDbPath: staged }))
    applyPendingBrowserCookieImports(target)
    expect(existsSync(staged)).toBe(true)
    expect(existsSync(join(userData, 'Partitions', 'test', 'Cookies'))).toBe(false)

    const metadataLock = `${target.resolveMetadataPath()}.tmp`
    mkdirSync(metadataLock)
    expect(() =>
      clearPendingBrowserCookieImport({ ...target, partition: target.defaultPartition })
    ).toThrow()
    expect(existsSync(staged)).toBe(true)
    expect(existsSync(`${staged}-journal`)).toBe(true)
    rmSync(metadataLock, { recursive: true })
    clearPendingBrowserCookieImport({
      ...target,
      partition: target.defaultPartition,
      consumeOnly: true
    })
    expect(JSON.parse(readFileSync(target.resolveMetadataPath(), 'utf8'))).toMatchObject({
      pendingCookieDbPath: null,
      pendingCookieImports: { 'persist:test': { format: 'consumed', path: staged } }
    })
    expect(existsSync(staged)).toBe(true)
    applyPendingBrowserCookieImports(target)
    expect(existsSync(staged)).toBe(false)
    expect(existsSync(`${staged}-journal`)).toBe(false)
    expect(existsSync(join(userData, 'Partitions', 'test', 'Cookies'))).toBe(false)
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})

it('recovers an interrupted first publication with only transplantable in-scope rows', () => {
  userData = mkdtempSync(join(tmpdir(), 'orca-cookie-publication-'))
  try {
    const target = {
      resolveMetadataPath: () => join(userData, 'meta.json'),
      defaultPartition: 'persist:test',
      tempRoot: userData,
      activeOrcaProfileId: 'local'
    }
    const staged = join(userData, 'staged')
    const db = createChromiumCookieTestDatabase(staged, [
      { name: 'sid', value: 'kept' },
      { name: 'SID', domain: '.google.com', value: 'excluded' },
      { name: 'other', domain: '.example.org', value: 'outside' }
    ])
    db.exec(`CREATE TABLE orca_cookie_import_scope (domain TEXT, format_version INTEGER);
      INSERT INTO orca_cookie_import_scope VALUES ('example.com', 1), ('google.com', 1)`)
    db.close()
    writeFileSync(
      target.resolveMetadataPath(),
      JSON.stringify({
        pendingCookieImports: { 'persist:test': { format: 'publishing-v1', path: staged } }
      })
    )
    applyPendingBrowserCookieImports(target)
    const live = new DatabaseSync(join(userData, 'Partitions', 'test', 'Cookies'), {
      readOnly: true
    })
    try {
      expect(live.prepare('SELECT value FROM cookies').all()).toEqual([{ value: 'kept' }])
    } finally {
      live.close()
    }
    expect(existsSync(staged)).toBe(false)
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})
