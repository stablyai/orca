import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  mkdirSync,
  renameSync
} from 'node:fs'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openProfileStateDatabase } from '../persistence/profile-state/database/profile-state-database'
import {
  createDefaultLocalOrcaProfile,
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  ORCA_PROFILE_INDEX_SCHEMA_VERSION,
  type OrcaProfileIndex
} from '../../shared/orca-profiles/orca-profiles'

const testState = { dir: '' }

// Profile resolution uses AppEnvironment; an Electron mock would leave the global fake directory.
installFakeAppEnvironment({ getPath: () => testState.dir })

async function loadProfileIndexStore() {
  vi.resetModules()
  return import('./profile-index-store')
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf-8'))
}

describe('profile index store', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-profile-test-'))
    // Global test setup reinstalls its own fake before each test.
    installFakeAppEnvironment({ getPath: () => testState.dir })
  })

  afterEach(() => {
    removeTreeSync(testState.dir)
  })

  it('uses an existing active profile data file without overwriting it from legacy state', async () => {
    const profileId = 'work-profile'
    const profileDirectory = join(testState.dir, 'profiles', profileId)
    const profileData = { schemaVersion: 1, repos: [{ id: 'profile-repo' }] }
    mkdirSync(profileDirectory, { recursive: true })
    writeFileSync(join(profileDirectory, 'orca-data.json'), JSON.stringify(profileData), 'utf-8')
    writeFileSync(
      join(testState.dir, 'orca-data.json'),
      JSON.stringify({ schemaVersion: 1, repos: [{ id: 'legacy-repo' }] }),
      'utf-8'
    )
    const index: OrcaProfileIndex = {
      schemaVersion: ORCA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: profileId,
      profiles: [
        {
          id: profileId,
          name: 'Work',
          avatar: { kind: 'initials', initials: 'W', color: 'neutral' },
          kind: 'local',
          createdAt: 1,
          updatedAt: 1,
          lastOpenedAt: 1
        }
      ]
    }
    writeFileSync(join(testState.dir, 'orca-profile-index.json'), JSON.stringify(index), 'utf-8')

    const { ensureActiveOrcaProfile } = await loadProfileIndexStore()
    const activeProfile = ensureActiveOrcaProfile()

    expect(activeProfile.profile.id).toBe(profileId)
    expect(activeProfile.dataFile).toBe(join(profileDirectory, 'orca-data.json'))
    expect(activeProfile.stateDatabaseFile).toBe(join(profileDirectory, 'profile-state.db'))
    expect(readJson(activeProfile.dataFile)).toEqual(profileData)
  })

  it('does not copy legacy JSON into a database-only default profile', async () => {
    writeFileSync(
      join(testState.dir, 'orca-data.json'),
      JSON.stringify({ settings: { theme: 'legacy' } }),
      'utf-8'
    )
    const profileDirectory = join(testState.dir, 'profiles', DEFAULT_LOCAL_ORCA_PROFILE_ID)
    mkdirSync(profileDirectory, { recursive: true })
    const database = openProfileStateDatabase(
      join(profileDirectory, 'profile-state.db'),
      DEFAULT_LOCAL_ORCA_PROFILE_ID
    )
    database.db.close()

    const { ensureActiveOrcaProfile } = await loadProfileIndexStore()
    const activeProfile = ensureActiveOrcaProfile()

    expect(activeProfile.stateDatabaseFile).toBe(join(profileDirectory, 'profile-state.db'))
    expect(existsSync(activeProfile.dataFile)).toBe(false)
    expect(readFileSync(join(testState.dir, 'orca-data.json'), 'utf-8')).toContain('legacy')
  })

  it.each([
    'orca-data.json.sqlite-export.1.json',
    'profile-state.db.backup.1789999999999-00000000-0000-4000-8000-000000000000.db',
    'profile-state.db-wal',
    'profile-state.db-shm',
    'profile-state.db-journal',
    'profile-state.db.authority'
  ])('does not seed a stale mirror when %s exists without the database', async (artifact) => {
    writeFileSync(
      join(testState.dir, 'orca-data.json'),
      JSON.stringify({ settings: { theme: 'legacy' } }),
      'utf-8'
    )
    const profileDirectory = join(testState.dir, 'profiles', DEFAULT_LOCAL_ORCA_PROFILE_ID)
    mkdirSync(profileDirectory, { recursive: true })
    writeFileSync(
      join(profileDirectory, artifact),
      JSON.stringify({ settings: { theme: 'migrated' } }),
      'utf-8'
    )

    const { ensureActiveOrcaProfile } = await loadProfileIndexStore()
    const activeProfile = ensureActiveOrcaProfile()

    expect(existsSync(activeProfile.dataFile)).toBe(false)
    expect(readFileSync(join(testState.dir, 'orca-data.json'), 'utf-8')).toContain('legacy')
  })

  it('supersedes a sign-in still in flight before the switch is published', async () => {
    const { createLocalOrcaProfile, setActiveOrcaProfile } = await loadProfileIndexStore()
    const attempts = await import('./cloud-auth/profile-cloud-connect-attempts')
    const created = createLocalOrcaProfile({ name: 'Work' })
    const attempt = attempts.beginCloudConnectAttempt()

    setActiveOrcaProfile(created.profile.id)

    expect(attempts.isCloudConnectAttemptSuperseded(attempt)).toBe(true)
  })

  const posixIt = process.platform === 'win32' ? it.skip : it
  posixIt('writes a fresh profile index when umask removes owner-write permission', async () => {
    const store = await loadProfileIndexStore()
    const indexPath = (await import('./profile-storage-paths')).getOrcaProfileIndexPath()
    const profile = createDefaultLocalOrcaProfile(1)
    const index: OrcaProfileIndex = {
      schemaVersion: ORCA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: profile.id,
      profiles: [profile]
    }
    const originalUmask = process.umask(0o200)

    try {
      expect(() => store.writeProfileIndex(indexPath, index)).not.toThrow()
    } finally {
      process.umask(originalUmask)
    }

    expect(readJson(indexPath)).toEqual(index)
  })

  it('retains the selected profile when only its backup index remains', async () => {
    const store = await loadProfileIndexStore()
    store.ensureActiveOrcaProfile()
    const created = store.createLocalOrcaProfile({ name: 'Work' })
    store.setActiveOrcaProfile(created.profile.id)
    const indexPath = (await import('./profile-storage-paths')).getOrcaProfileIndexPath()
    renameSync(indexPath, `${indexPath}.bak`)

    expect((await store.readInitializedActiveOrcaProfile(testState.dir)).profile.id).toBe(
      created.profile.id
    )
    expect(existsSync(indexPath)).toBe(false)
    expect(store.loadOrCreateProfileIndex(testState.dir).activeProfileId).toBe(created.profile.id)
    expect(store.ensureActiveOrcaProfile().profile.id).toBe(created.profile.id)
    expect(readJson(indexPath)).toMatchObject({ activeProfileId: created.profile.id })
  })

  it.each(['{', '{"profiles":[]}'])(
    'reads the backup without modifying an invalid primary (%s)',
    async (invalid) => {
      const store = await loadProfileIndexStore()
      const indexPath = (await import('./profile-storage-paths')).getOrcaProfileIndexPath()
      const profile = createDefaultLocalOrcaProfile(1)
      const backup = JSON.stringify({ activeProfileId: profile.id, profiles: [profile] })
      writeFileSync(indexPath, invalid)
      writeFileSync(`${indexPath}.bak`, backup)

      expect((await store.readInitializedActiveOrcaProfile(testState.dir)).profile).toEqual(profile)
      expect(readFileSync(indexPath, 'utf8')).toBe(invalid)
      expect(readFileSync(`${indexPath}.bak`, 'utf8')).toBe(backup)
      expect(existsSync(join(testState.dir, 'profiles'))).toBe(false)

      writeFileSync(`${indexPath}.bak`, invalid)
      await expect(store.readInitializedActiveOrcaProfile(testState.dir)).rejects.toThrow(
        'Could not read the active Orca profile'
      )
    }
  )

  it('rejects profile ids that are not safe path segments', async () => {
    const store = await loadProfileIndexStore()
    const indexPath = (await import('./profile-storage-paths')).getOrcaProfileIndexPath()
    const index: OrcaProfileIndex = {
      schemaVersion: ORCA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: '../../escape',
      profiles: [
        {
          id: '../../escape',
          name: 'Evil',
          avatar: { kind: 'initials', initials: 'E', color: 'neutral' },
          kind: 'local',
          createdAt: 1,
          updatedAt: 1,
          lastOpenedAt: 1
        }
      ]
    }
    mkdirSync(testState.dir, { recursive: true })
    writeFileSync(indexPath, JSON.stringify(index), 'utf-8')

    expect(() => store.ensureActiveOrcaProfile()).toThrow('Could not read active profile index')
    expect(readJson(indexPath)).toEqual(index)
  })

  it('replaces a hard-linked backup without mutating the unrelated inode', async () => {
    const store = await loadProfileIndexStore()
    const indexPath = (await import('./profile-storage-paths')).getOrcaProfileIndexPath()
    const first = createDefaultLocalOrcaProfile(1)
    const firstIndex: OrcaProfileIndex = {
      schemaVersion: ORCA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: first.id,
      profiles: [first]
    }
    store.writeProfileIndex(indexPath, firstIndex)

    const unrelated = join(testState.dir, 'unrelated.json')
    writeFileSync(unrelated, '{"preserve":true}', 'utf-8')
    linkSync(unrelated, `${indexPath}.bak`)

    const second = { ...first, name: 'Updated' }
    const secondIndex: OrcaProfileIndex = { ...firstIndex, profiles: [second] }
    store.writeProfileIndex(indexPath, secondIndex)

    expect(readFileSync(unrelated, 'utf-8')).toBe('{"preserve":true}')
    expect(readJson(`${indexPath}.bak`)).toEqual(firstIndex)
    expect(readJson(indexPath)).toEqual(secondIndex)
  })

  it('serves reads from memory and writes through when owned, while unowned callers still read disk', async () => {
    const store = await loadProfileIndexStore()
    const indexPath = (await import('./profile-storage-paths')).getOrcaProfileIndexPath()

    // Owned process starting with a missing index creates it once and caches it.
    const { acquireDesktopProfileInstanceLock } =
      await import('../startup/profile-startup/desktop-profile-instance-lock')
    const admission = acquireDesktopProfileInstanceLock(testState.dir)
    expect(admission.state).toBe('acquired')
    if (admission.state === 'acquired') {
      onTestFinished(() => admission.lock.release())
    }
    const initial = store.ensureActiveOrcaProfile(testState.dir)
    expect(initial.profile.id).toBe(DEFAULT_LOCAL_ORCA_PROFILE_ID)
    expect(existsSync(indexPath)).toBe(true)

    // Deleting the file underneath does not break owned reads or recreate the file.
    unlinkSync(indexPath)
    expect(store.readProfileIndex(indexPath)?.activeProfileId).toBe(DEFAULT_LOCAL_ORCA_PROFILE_ID)
    expect(store.getOrcaProfileListState(testState.dir).activeProfileId).toBe(
      DEFAULT_LOCAL_ORCA_PROFILE_ID
    )
    expect(existsSync(indexPath)).toBe(false)

    // Owner writes update memory immediately after atomic rename.
    const created = store.createLocalOrcaProfile({ name: 'Work' }, testState.dir)
    unlinkSync(indexPath)
    expect(store.getOrcaProfileListState(testState.dir).profiles.map((p) => p.id)).toContain(
      created.profile.id
    )

    // Switching active profile updates memory and ensures the new profile directory once.
    store.setActiveOrcaProfile(created.profile.id, testState.dir)
    unlinkSync(indexPath)
    const switched = store.ensureActiveOrcaProfile(testState.dir)
    expect(switched.profile.id).toBe(created.profile.id)
    expect(existsSync(switched.profileDirectory)).toBe(true)

    // A fresh unowned module instance still reads external disk changes directly.
    const unownedStore = await loadProfileIndexStore()
    const externalProfile = createDefaultLocalOrcaProfile(2)
    const externalIndex: OrcaProfileIndex = {
      schemaVersion: ORCA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: externalProfile.id,
      profiles: [{ ...externalProfile, name: 'External' }]
    }
    writeFileSync(indexPath, JSON.stringify(externalIndex), 'utf-8')
    expect(unownedStore.getOrcaProfileListState(testState.dir).profiles[0]?.name).toBe('External')

    const updatedExternal: OrcaProfileIndex = {
      ...externalIndex,
      profiles: [{ ...externalProfile, name: 'External Updated' }]
    }
    writeFileSync(indexPath, JSON.stringify(updatedExternal), 'utf-8')
    expect(unownedStore.getOrcaProfileListState(testState.dir).profiles[0]?.name).toBe(
      'External Updated'
    )
  })

  it('reads a later profile write from disk when the desktop profile lock was unavailable', async () => {
    const desktopStore = await loadProfileIndexStore()
    const { acquireDesktopProfileInstanceLock } =
      await import('../startup/profile-startup/desktop-profile-instance-lock')
    const { acquireOrcadInstanceLock, ORCAD_LOCK_FILE_NAME } =
      await import('../orcad/instance-lock/orcad-instance-lock')
    const lockPath = join(testState.dir, ORCAD_LOCK_FILE_NAME)
    mkdirSync(lockPath)
    expect(acquireDesktopProfileInstanceLock(testState.dir).state).toBe('unavailable')
    expect(desktopStore.getOrcaProfileListState(testState.dir).profiles).toHaveLength(1)

    removeTreeSync(lockPath)
    const writerLock = acquireOrcadInstanceLock(testState.dir, { enforcePrivateDataRoot: false })
    onTestFinished(() => writerLock.release())
    const writerStore = await loadProfileIndexStore()
    writerStore.createLocalOrcaProfile({ name: 'From orcad' }, testState.dir)

    expect(
      desktopStore.getOrcaProfileListState(testState.dir).profiles.map(({ name }) => name)
    ).toContain('From orcad')
  })

  it('reads external profile writes from disk after the desktop lock is taken over', async () => {
    const desktopStore = await loadProfileIndexStore()
    const { acquireDesktopProfileInstanceLock } =
      await import('../startup/profile-startup/desktop-profile-instance-lock')
    const { acquireOrcadInstanceLock } = await import('../orcad/instance-lock/orcad-instance-lock')
    const { ORCAD_LOCK_HEARTBEAT_MS } =
      await import('../orcad/instance-lock/orcad-lock-clone-machine')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })

    const admission = acquireDesktopProfileInstanceLock(testState.dir)
    if (admission.state !== 'acquired') {
      throw new Error('Could not acquire the desktop profile lock')
    }
    onTestFinished(() => admission.lock.release())
    expect(desktopStore.getOrcaProfileListState(testState.dir).profiles).toHaveLength(1)

    unlinkSync(admission.lock.path)
    const writerLock = acquireOrcadInstanceLock(testState.dir, { enforcePrivateDataRoot: false })
    onTestFinished(() => writerLock.release())
    const writerStore = await loadProfileIndexStore()
    writerStore.createLocalOrcaProfile({ name: 'From the new owner' }, testState.dir)

    vi.advanceTimersByTime(ORCAD_LOCK_HEARTBEAT_MS)
    await vi.waitFor(() =>
      expect(
        desktopStore.getOrcaProfileListState(testState.dir).profiles.map(({ name }) => name)
      ).toContain('From the new owner')
    )
  })

  it('preserves backup when an owned process recovers from .bak after a corrupt primary', async () => {
    const store = await loadProfileIndexStore()
    const indexPath = (await import('./profile-storage-paths')).getOrcaProfileIndexPath()
    const profile = createDefaultLocalOrcaProfile(1)
    const validIndex: OrcaProfileIndex = {
      schemaVersion: ORCA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: profile.id,
      profiles: [profile]
    }
    mkdirSync(testState.dir, { recursive: true })
    writeFileSync(indexPath, '{corrupt', 'utf-8')
    writeFileSync(`${indexPath}.bak`, JSON.stringify(validIndex), 'utf-8')

    store.ownProfileIndexInThisProcess(testState.dir)
    expect(store.readProfileIndex(indexPath)).toEqual(validIndex)

    // Writing a new profile must not back up the corrupt primary over .bak.
    const created = store.createLocalOrcaProfile({ name: 'Recovered' }, testState.dir)
    expect(readJson(`${indexPath}.bak`)).toEqual(validIndex)
    expect(readJson(indexPath)).toMatchObject({
      profiles: expect.arrayContaining([expect.objectContaining({ id: created.profile.id })])
    })

    // Once a valid primary has been written, the next write rolls it into .bak.
    store.setActiveOrcaProfile(created.profile.id, testState.dir)
    const validBackupAfterSwitch = readJson(`${indexPath}.bak`)
    expect(validBackupAfterSwitch).toMatchObject({
      activeProfileId: profile.id,
      profiles: expect.arrayContaining([expect.objectContaining({ id: created.profile.id })])
    })

    // If the primary becomes corrupt mid-session, a later write must not copy corrupt bytes into .bak.
    writeFileSync(indexPath, '{corrupt-mid-session', 'utf-8')
    store.createLocalOrcaProfile({ name: 'After Corruption' }, testState.dir)
    expect(readJson(`${indexPath}.bak`)).toEqual(validBackupAfterSwitch)
  })
})
