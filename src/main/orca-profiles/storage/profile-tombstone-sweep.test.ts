import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdirSync,
  readFileSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { DEFAULT_LOCAL_ORCA_PROFILE_ID } from '../../../shared/orca-profiles/orca-profiles'
import {
  createLocalOrcaProfile,
  ensureActiveOrcaProfile,
  loadOrCreateProfileIndex,
  writeProfileIndex
} from '../profile-index-store'
import {
  getOrcaProfileDirectory,
  getOrcaProfileIndexPath,
  getOrcaProfilesDirectory
} from '../profile-storage-paths'
import { sweepDeletedProfileTombstones } from './profile-tombstone-sweep'

const testState = { dir: '' }

// Profile resolution uses AppEnvironment; an Electron mock would leave the global fake directory.
installFakeAppEnvironment({ getPath: () => testState.dir })

describe('sweepDeletedProfileTombstones', () => {
  let userDataPath: string
  let outsideDir: string

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-tombstone-sweep-'))
    outsideDir = mkdtempSync(join(tmpdir(), 'orca-tombstone-outside-'))
    testState.dir = userDataPath
    ensureActiveOrcaProfile(userDataPath)
    vi.spyOn(console, 'info').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    removeTreeSync(userDataPath)
    removeTreeSync(outsideDir)
  })

  it('finishes removing a profile whose delete crashed after the rename', async () => {
    const gone = createLocalOrcaProfile({ name: 'Gone' }, userDataPath).profile
    const live = createLocalOrcaProfile({ name: 'Live' }, userDataPath).profile
    writeFileSync(join(getOrcaProfileDirectory(gone.id, userDataPath), 'Cookies'), 'secret')
    // State a crash leaves behind: out of the index, renamed to a tombstone, not yet removed.
    const index = loadOrCreateProfileIndex(userDataPath)
    writeProfileIndex(getOrcaProfileIndexPath(userDataPath), {
      ...index,
      profiles: index.profiles.filter((profile) => profile.id !== gone.id)
    })
    const tombstone = `${gone.id}.deleted-1700000000000`
    renameSync(
      getOrcaProfileDirectory(gone.id, userDataPath),
      join(getOrcaProfilesDirectory(userDataPath), tombstone)
    )

    const swept = await sweepDeletedProfileTombstones(userDataPath)

    expect(swept).toEqual([tombstone])
    expect(readdirSync(getOrcaProfilesDirectory(userDataPath)).sort()).toEqual(
      [DEFAULT_LOCAL_ORCA_PROFILE_ID, live.id].sort()
    )
  })

  it('leaves live profiles, unrelated entries, malformed tombstone names and symlinks alone', async () => {
    const live = createLocalOrcaProfile({ name: 'Live' }, userDataPath).profile
    const profilesDir = getOrcaProfilesDirectory(userDataPath)
    const liveTombstoneLookalike = join(profilesDir, `${live.id}.deleted-5`)
    const malformed = join(profilesDir, `${live.id}.deleted-abc`)
    const unrelated = join(profilesDir, 'notes')
    const outsideFile = join(outsideDir, 'precious.txt')
    mkdirSync(liveTombstoneLookalike)
    mkdirSync(malformed)
    mkdirSync(unrelated)
    writeFileSync(outsideFile, 'keep')
    symlinkSync(outsideDir, join(profilesDir, 'ghost.deleted-9'))

    const swept = await sweepDeletedProfileTombstones(userDataPath)

    expect(swept).toEqual([])
    expect(readFileSync(outsideFile, 'utf8')).toBe('keep')
    expect(readdirSync(profilesDir).sort()).toEqual(
      [
        DEFAULT_LOCAL_ORCA_PROFILE_ID,
        live.id,
        `${live.id}.deleted-5`,
        `${live.id}.deleted-abc`,
        'ghost.deleted-9',
        'notes'
      ].sort()
    )
  })

  it('does nothing when the index cannot be read', async () => {
    const profilesDir = getOrcaProfilesDirectory(userDataPath)
    const tombstone = join(profilesDir, 'ghost.deleted-7')
    mkdirSync(tombstone)
    rmSync(getOrcaProfileIndexPath(userDataPath))

    const swept = await sweepDeletedProfileTombstones(userDataPath)

    expect(swept).toEqual([])
    expect(readdirSync(profilesDir)).toContain('ghost.deleted-7')
  })
})
