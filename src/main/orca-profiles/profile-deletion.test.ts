import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import {
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  type OrcaProfileSummary
} from '../../shared/orca-profiles/orca-profiles'
import { deleteOrcaProfile } from './profile-deletion'
import {
  createLocalOrcaProfile,
  ensureActiveOrcaProfile,
  loadOrCreateProfileIndex,
  readProfileIndex,
  writeProfileIndex
} from './profile-index-store'
import { getOrcaProfileDirectory, getOrcaProfileIndexPath } from './profile-storage-paths'

let userDataPath = ''

function createProfileWithData(name: string): string {
  const { profile } = createLocalOrcaProfile({ name }, userDataPath)
  writeFileSync(join(getOrcaProfileDirectory(profile.id, userDataPath), 'marker.txt'), name)
  return profile.id
}

describe('deleteOrcaProfile', () => {
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-profile-deletion-'))
    ensureActiveOrcaProfile(userDataPath)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    removeTreeSync(userDataPath)
  })

  it('removes the profile, its directory and its browser storage, and nothing of another profile', async () => {
    const work = createProfileWithData('Work')
    const side = createProfileWithData('Side')
    const browserStorage = join(userDataPath, 'Partitions', 'orca-profile-work-browser-default')
    mkdirSync(browserStorage, { recursive: true })
    writeFileSync(join(browserStorage, 'Cookies'), 'cookie')

    const result = await deleteOrcaProfile(work, {
      userDataPath,
      listBrowserStorageDirectories: async () => [browserStorage]
    })

    const remaining = [DEFAULT_LOCAL_ORCA_PROFILE_ID, side]
    expect(result.profiles.map((profile) => profile.id)).toEqual(remaining)
    expect(loadOrCreateProfileIndex(userDataPath).profiles.map((profile) => profile.id)).toEqual(
      remaining
    )
    expect(readdirSync(join(userDataPath, 'profiles')).sort()).toEqual([...remaining].sort())
    expect(existsSync(browserStorage)).toBe(false)
    expect(
      readFileSync(join(getOrcaProfileDirectory(side, userDataPath), 'marker.txt'), 'utf8')
    ).toBe('Side')
  })

  it('refuses a profile that is active, the default, signed in or open this run, and changes nothing', async () => {
    const work = createProfileWithData('Work')
    const team = createProfileWithData('Team')
    const opened = createProfileWithData('Opened')
    const index = loadOrCreateProfileIndex(userDataPath)
    const indexPath = getOrcaProfileIndexPath(userDataPath)
    const profiles: OrcaProfileSummary[] = index.profiles.map((profile) =>
      profile.id === team
        ? {
            ...profile,
            kind: 'cloud-linked',
            cloud: {
              cloudProfileId: 'cloud-profile',
              userId: 'user',
              email: 'user@example.com',
              linkedAt: 1
            }
          }
        : profile
    )
    writeProfileIndex(indexPath, { ...index, activeProfileId: work, profiles })
    const indexBefore = readFileSync(indexPath, 'utf8')

    await expect(deleteOrcaProfile(work, { userDataPath })).rejects.toThrow(
      'orca_profile_delete_blocked_active'
    )
    await expect(
      deleteOrcaProfile(DEFAULT_LOCAL_ORCA_PROFILE_ID, { userDataPath })
    ).rejects.toThrow('orca_profile_delete_blocked_default')
    await expect(deleteOrcaProfile(team, { userDataPath })).rejects.toThrow(
      'orca_profile_delete_blocked_signed-in'
    )
    await expect(
      deleteOrcaProfile(opened, { userDataPath, openedThisRunProfileIds: [opened] })
    ).rejects.toThrow('orca_profile_delete_blocked_restart-required')

    expect(readFileSync(indexPath, 'utf8')).toBe(indexBefore)
    for (const profileId of [work, team, opened]) {
      expect(existsSync(join(getOrcaProfileDirectory(profileId, userDataPath), 'marker.txt'))).toBe(
        true
      )
    }
  })

  it('keeps the profile when its directory cannot be moved away', async () => {
    const work = createProfileWithData('Work')
    const directory = getOrcaProfileDirectory(work, userDataPath)
    vi.spyOn(Date, 'now').mockReturnValue(1234)
    // A non-empty directory already at the retired path makes the rename fail on every platform.
    mkdirSync(`${directory}.deleted-1234`)
    writeFileSync(join(`${directory}.deleted-1234`, 'occupied'), '')

    await expect(deleteOrcaProfile(work, { userDataPath })).rejects.toThrow()

    expect(loadOrCreateProfileIndex(userDataPath).profiles.map((profile) => profile.id)).toContain(
      work
    )
    expect(readFileSync(join(directory, 'marker.txt'), 'utf8')).toBe('Work')
  })

  it('drops the deleted profile from the index backup so it cannot come back', async () => {
    const work = createProfileWithData('Work')
    createProfileWithData('Side')

    await deleteOrcaProfile(work, { userDataPath })

    const backup = readFileSync(`${getOrcaProfileIndexPath(userDataPath)}.bak`, 'utf8')
    expect(backup).not.toContain(work)
  })

  it('does not resurrect a deleted profile from a stale backup when the primary index is corrupt', async () => {
    const work = createProfileWithData('Work')
    const side = createProfileWithData('Side')
    const indexPath = getOrcaProfileIndexPath(userDataPath)
    // The backup a delete leaves behind, if it were stale, still lists the profile.
    const preDeleteIndex = readFileSync(indexPath, 'utf8')
    await deleteOrcaProfile(work, { userDataPath })
    writeFileSync(`${indexPath}.bak`, preDeleteIndex)
    writeFileSync(indexPath, '{ corrupt')

    const recovered = readProfileIndex(indexPath)

    expect(recovered?.profiles.map((profile) => profile.id)).toEqual([
      DEFAULT_LOCAL_ORCA_PROFILE_ID,
      side
    ])
  })

  it('still recovers live profiles from the backup when the primary index is corrupt', async () => {
    const work = createProfileWithData('Work')
    const side = createProfileWithData('Side')
    const indexPath = getOrcaProfileIndexPath(userDataPath)
    await deleteOrcaProfile(work, { userDataPath })
    writeFileSync(indexPath, '{ corrupt')

    const recovered = readProfileIndex(indexPath)

    expect(recovered?.profiles.map((profile) => profile.id)).toEqual([
      DEFAULT_LOCAL_ORCA_PROFILE_ID,
      side
    ])
  })
})
