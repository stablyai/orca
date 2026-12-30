import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from '../database/profile-state-database'
import { readProfileStateSnapshot } from '../documents/profile-state-documents'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import { writeProfileStateBackup } from './profile-state-backup-job'
import { profileStateDatabaseBackups } from './profile-state-backup-path'
import { ProfileStateBackupRotation } from './profile-state-backup-rotation'
import {
  ensureProfileStatePreMigrationBackup,
  profileStatePreMigrationBackupPath
} from './profile-state-pre-migration-backup'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function themeIn(path: string, profileId: string): unknown {
  const opened = openProfileStateDatabaseReadOnly(path, profileId)
  try {
    return JSON.parse(readProfileStateSnapshot(opened.db).json).settings?.theme
  } finally {
    opened.db.close()
  }
}

it('keeps the first pre-repair copy across later boots that changed the profile', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-pre-repair-backup-'))
  roots.push(root)
  const path = join(root, 'profile-state.db')
  const profileId = 'pre-repair'
  openProfileStateDatabase(path, profileId).db.close()
  const authority = new ProfileStateSqliteAuthority(path, profileId)
  authority.readInitialState().takeParsedState?.()
  authority.writeCompleteSerializedDomains([{ domain: 'settings', payload: '{"theme":"dark"}' }])

  // In-thread copy: the worker bundle only exists in built apps.
  const backup = writeProfileStateBackup
  expect(await ensureProfileStatePreMigrationBackup(path, profileId, backup)).toBe('ready')
  authority.writeCompleteSerializedDomains([{ domain: 'settings', payload: '{"theme":"light"}' }])
  expect(await ensureProfileStatePreMigrationBackup(path, profileId, backup)).toBe('ready')
  authority.close?.()

  expect(themeIn(profileStatePreMigrationBackupPath(path), profileId)).toBe('dark')
  expect(themeIn(path, profileId)).toBe('light')
})

it('keeps the latest saved settings recoverable after the system clock moves backward', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-backup-clock-correction-'))
  roots.push(root)
  const path = join(root, 'profile-state.db')
  const profileId = 'clock-correction'
  openProfileStateDatabase(path, profileId).db.close()
  const authority = new ProfileStateSqliteAuthority(path, profileId)
  let wallTime = Date.UTC(2026, 6, 10, 10)
  let elapsedTime = 0
  const rotation = new ProfileStateBackupRotation(
    path,
    profileId,
    () => wallTime,
    writeProfileStateBackup,
    () => elapsedTime
  )
  const retainedThemes = () =>
    profileStateDatabaseBackups(path).map((backup) => themeIn(backup.path, profileId))

  try {
    authority.readInitialState().takeParsedState?.()
    authority.writeCompleteSerializedDomains([{ domain: 'settings', payload: '{"theme":"dark"}' }])
    rotation.schedule()
    await rotation.drain()

    wallTime = Date.UTC(2026, 6, 3, 10, 30)
    elapsedTime = 1_800_000
    authority.writeCompleteSerializedDomains([{ domain: 'settings', payload: '{"theme":"light"}' }])
    rotation.schedule()
    await rotation.drain()
    expect(retainedThemes()).toEqual(['dark'])

    wallTime = Date.UTC(2026, 6, 3, 11)
    elapsedTime = 3_600_000
    rotation.schedule()
    await rotation.drain()
    expect(retainedThemes()).toEqual(['light', 'dark'])
  } finally {
    authority.close()
  }
})
