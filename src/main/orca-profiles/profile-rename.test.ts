import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import {
  createLocalOrcaProfile,
  ensureActiveOrcaProfile,
  loadOrCreateProfileIndex
} from './profile-index-store'
import { renameOrcaProfile } from './profile-rename'
import { getOrcaProfileIndexPath } from './profile-storage-paths'

let userDataPath = ''

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-profile-rename-'))
  ensureActiveOrcaProfile(userDataPath)
})

afterEach(() => {
  removeTreeSync(userDataPath)
})

it('stores the trimmed name and its initial for that profile only, and refuses a name with nothing to show', () => {
  const work = createLocalOrcaProfile({ name: 'Work' }, userDataPath).profile

  const result = renameOrcaProfile({ profileId: work.id, name: '  tecMTST  ' }, userDataPath)

  expect(result.profiles.find((profile) => profile.id === work.id)).toMatchObject({
    id: work.id,
    name: 'tecMTST',
    avatar: { kind: 'initials', initials: 'T', color: 'neutral' },
    kind: 'local',
    createdAt: work.createdAt
  })
  const indexPath = getOrcaProfileIndexPath(userDataPath)
  const stored = readFileSync(indexPath, 'utf8')
  expect(loadOrCreateProfileIndex(userDataPath).profiles.map((profile) => profile.name)).toEqual([
    'Personal',
    'tecMTST'
  ])

  expect(() => renameOrcaProfile({ profileId: work.id, name: '   ' }, userDataPath)).toThrow(
    'invalid_orca_profile_name'
  )
  expect(() => renameOrcaProfile({ profileId: 'missing', name: 'Other' }, userDataPath)).toThrow(
    'unknown_orca_profile'
  )
  expect(readFileSync(indexPath, 'utf8')).toBe(stored)
})
