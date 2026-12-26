import { mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../../shared/secure-storage/windows-security-addon.test-fixture'
import { openVibeLedger, vibeLedgerPath } from './ledger-database'

let profile: string
let home: string
let file: string
let directory: string
let security: ReturnType<typeof createFakeWindowsSecurity>

beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'vibe-ledger-acl-'))
  home = join(profile, 'synthetic-home')
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  file = vibeLedgerPath(profile, home)
  directory = dirname(file)
  security = createFakeWindowsSecurity()
  setWindowsSecurityForTests(security)
})

afterEach(async () => {
  vi.restoreAllMocks()
  resetWindowsSecurityLoadForTests()
  await rm(profile, { recursive: true, force: true })
})

it('keeps the database empty until both Windows ACLs are verified and can reopen after denial', async () => {
  security.failing.add(directory)
  await expect(openVibeLedger(profile, home, true)).rejects.toThrow(
    'restrict the Vibe ledger directory'
  )
  expect(await readdir(directory)).toEqual([])

  security.failing.clear()
  security.holdAsync = true
  const pending = openVibeLedger(profile, home, true)
  await setImmediate()
  expect(await readdir(directory)).toEqual([])
  security.releaseAsync()
  await setImmediate()
  expect(await readdir(directory)).toEqual([basename(file)])
  expect((await stat(file)).size).toBe(0)
  security.failing.add(file)
  security.releaseAsync()
  await expect(pending).rejects.toThrow('restrict the Vibe ledger database')
  expect((await stat(file)).size).toBe(0)
  expect(await readdir(directory)).toEqual([basename(file)])

  security.holdAsync = false
  security.failing.clear()
  const db = (await openVibeLedger(profile, home, true))!
  try {
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal')
    expect(db.prepare('SELECT count(*) AS n FROM events').get()).toEqual({ n: 0 })
  } finally {
    db.close()
  }
})

it.each(['directory', 'file'])(
  'rejects a replaced %s while Windows applies its ACL',
  async (entry) => {
    security.holdAsync = true
    const pending = openVibeLedger(profile, home, true)
    await setImmediate()
    if (entry === 'directory') {
      await rename(directory, join(profile, 'previous'))
      await mkdir(directory)
    } else {
      security.releaseAsync()
      await setImmediate()
      await rename(file, join(profile, 'previous.sqlite'))
      await writeFile(file, '')
    }
    security.releaseAsync()
    await expect(pending).rejects.toThrow('ledger path changed')
    if (entry === 'directory') {
      expect(await readdir(directory)).toEqual([])
    } else {
      expect((await stat(file)).size).toBe(0)
      expect(await readdir(directory)).toEqual([basename(file)])
    }
  }
)
