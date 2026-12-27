import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openProfileStateDatabase } from '../database/profile-state-database'
import { readProfileStateSnapshot } from '../documents/profile-state-documents'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import { writeProfileStateBackup } from './profile-state-backup-job'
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
  const opened = openProfileStateDatabase(path, profileId)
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
