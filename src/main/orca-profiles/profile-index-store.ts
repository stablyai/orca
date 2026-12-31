import {
  restoreAgentCliLocks,
  clearPendingAgentCliLocks
} from './cloud-auth/profile-agent-cli-lock'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { writeRollingFileBackup } from '../filesystem/rolling-file-backup'
import { bestEffortFsyncDirectorySync, fsyncFileSync } from '#shared/secure-storage/secure-file'
import {
  createDefaultLocalOrcaProfile,
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  DEFAULT_LOCAL_ORCA_PROFILE_NAME,
  ORCA_PROFILE_INDEX_SCHEMA_VERSION,
  type CreateLocalOrcaProfileArgs,
  type CreateLocalOrcaProfileResult,
  type OrcaProfileIndex,
  type OrcaProfileListState,
  type OrcaProfileSummary
} from '#shared/orca-profiles/orca-profiles'
import {
  getOrcaProfileDataFile,
  getOrcaProfileDirectory,
  getOrcaProfileIndexPath,
  getOrcaProfileStateDatabaseFile,
  hasOrcaProfileStateDatabase,
  getProfileUserDataPath
} from './profile-storage-paths'
import { copyLegacyStateToProfile } from './storage/profile-legacy-state-import'
import { supersedeCloudConnectAttempts } from './cloud-auth/profile-cloud-connect-attempts'
import { observeActiveTeamProfile } from './cloud-auth/active-team-capabilities'
import { profileStateJsonExportPaths } from '../persistence/profile-state/legacy-json/profile-state-export-path'
import { hasProfileStateAuthorityMarker } from '../persistence/profile-state/database/profile-state-authority-marker'
import { profileStateDatabaseBackups } from '../persistence/profile-state/backup/profile-state-backup-path'
import { normalizeProfileIndex, sanitizeProfileName } from './profile-index-schema'

export type ActiveOrcaProfileState = {
  index: OrcaProfileIndex
  profile: OrcaProfileSummary
  dataFile: string
  stateDatabaseFile: string
  profileDirectory: string
}

export function readProfileIndexFile(indexPath: string): OrcaProfileIndex | null {
  try {
    const index = normalizeProfileIndex(JSON.parse(readFileSync(indexPath, 'utf-8')))
    return index
  } catch {
    return null
  }
}

type OwnedProfileIndexState = {
  indexPath: string
  index: OrcaProfileIndex | null
  ensuredProfileId: string | null
}

let owned: OwnedProfileIndexState | null = null

export function ownProfileIndexInThisProcess(userDataPath: string): void {
  owned = {
    indexPath: getOrcaProfileIndexPath(userDataPath),
    index: null,
    ensuredProfileId: null
  }
}

export function releaseProfileIndexInThisProcess(): void {
  owned = null
}

function getOwnedState(indexPath: string): OwnedProfileIndexState | null {
  return owned !== null && owned.indexPath === indexPath ? owned : null
}

/** Read-only connector previews must not initialize or repair a server profile. */
export async function readActiveProfileCloud(userDataPath: string) {
  return (await readActiveProfile(userDataPath))?.cloud
}

/** Never initializes or repairs the index; undefined when it can't be read. */
export async function readActiveProfile(
  userDataPath: string
): Promise<OrcaProfileSummary | undefined> {
  const path = getOrcaProfileIndexPath(userDataPath)
  const ownedIndex = getOwnedState(path)?.index
  if (ownedIndex) {
    return getActiveProfile(ownedIndex)
  }
  const read = (file: string) =>
    readFile(file, 'utf8')
      .then((json) => normalizeProfileIndex(JSON.parse(json)))
      .catch(() => null)
  const index = (await read(path)) ?? (await read(`${path}.bak`))
  return index ? getActiveProfile(index) : undefined
}

export function readProfileIndex(indexPath: string): OrcaProfileIndex | null {
  const ownedState = getOwnedState(indexPath)
  if (ownedState?.index) {
    return ownedState.index
  }
  // Recover from backup rather than orphan other profiles by resetting a corrupt index.
  const index = readProfileIndexFile(indexPath) ?? readProfileIndexFile(`${indexPath}.bak`)
  restoreAgentCliLocks(indexPath, index)
  if (ownedState && index) {
    ownedState.index = index
  }
  return index
}

function readExistingProfileIndex(indexPath: string): OrcaProfileIndex | null {
  const index = readProfileIndex(indexPath)
  if (!index && (existsSync(indexPath) || existsSync(`${indexPath}.bak`))) {
    throw new Error(`Could not read active profile index ${indexPath}`)
  }
  return index
}

export function writeProfileIndex(indexPath: string, index: OrcaProfileIndex): void {
  const ownedState = getOwnedState(indexPath)
  mkdirSync(dirname(indexPath), { recursive: true })
  // Never replace the recovery backup with a corrupt primary index.
  if (existsSync(indexPath) && readProfileIndexFile(indexPath)) {
    try {
      writeRollingFileBackup(indexPath, `${indexPath}.bak`)
    } catch {
      // Backup failure must not block the primary write.
    }
  }
  const tmpPath = `${indexPath}.tmp`
  writeFileSync(tmpPath, JSON.stringify(index, null, 2), 'utf-8')
  fsyncFileSync(tmpPath)
  renameSync(tmpPath, indexPath)
  clearPendingAgentCliLocks(indexPath)
  if (ownedState) {
    ownedState.index = index
  }
  const active = index.profiles.find((profile) => profile.id === index.activeProfileId)
  if (active) {
    observeActiveTeamProfile(dirname(indexPath), active)
  }
  bestEffortFsyncDirectorySync(dirname(indexPath))
}

function createInitialProfileIndex(now = Date.now()): OrcaProfileIndex {
  const profile = createDefaultLocalOrcaProfile(now)
  return {
    schemaVersion: ORCA_PROFILE_INDEX_SCHEMA_VERSION,
    activeProfileId: profile.id,
    profiles: [profile]
  }
}

export function loadOrCreateProfileIndex(userDataPath: string): OrcaProfileIndex {
  const indexPath = getOrcaProfileIndexPath(userDataPath)
  const index = readExistingProfileIndex(indexPath)
  if (index) {
    return index
  }
  const nextIndex = createInitialProfileIndex()
  writeProfileIndex(indexPath, nextIndex)
  return nextIndex
}

function getActiveProfile(index: OrcaProfileIndex): OrcaProfileSummary {
  return (
    index.profiles.find((profile) => profile.id === index.activeProfileId) ??
    index.profiles[0] ??
    createDefaultLocalOrcaProfile(Date.now())
  )
}

function buildActiveOrcaProfileState(
  index: OrcaProfileIndex,
  profile: OrcaProfileSummary,
  userDataPath: string
): ActiveOrcaProfileState {
  return {
    index,
    profile,
    dataFile: getOrcaProfileDataFile(profile.id, userDataPath),
    stateDatabaseFile: getOrcaProfileStateDatabaseFile(profile.id, userDataPath),
    profileDirectory: getOrcaProfileDirectory(profile.id, userDataPath)
  }
}

export function ensureActiveOrcaProfile(
  userDataPath = getProfileUserDataPath()
): ActiveOrcaProfileState {
  const indexPath = getOrcaProfileIndexPath(userDataPath)
  const ownedState = getOwnedState(indexPath)
  if (
    ownedState?.index &&
    ownedState.ensuredProfileId !== null &&
    ownedState.index.activeProfileId === ownedState.ensuredProfileId
  ) {
    const activeProfile = getActiveProfile(ownedState.index)
    if (activeProfile.id === ownedState.ensuredProfileId) {
      return buildActiveOrcaProfileState(ownedState.index, activeProfile, userDataPath)
    }
  }

  let index = readExistingProfileIndex(indexPath)
  let shouldWriteIndex = !existsSync(indexPath)

  if (!index) {
    index = createInitialProfileIndex()
    shouldWriteIndex = true
  }

  const activeProfile = getActiveProfile(index)
  if (activeProfile.id !== index.activeProfileId) {
    index = { ...index, activeProfileId: activeProfile.id }
    shouldWriteIndex = true
  }

  const profileDirectory = getOrcaProfileDirectory(activeProfile.id, userDataPath)
  mkdirSync(profileDirectory, { recursive: true })
  const profileDatabaseFile = getOrcaProfileStateDatabaseFile(activeProfile.id, userDataPath)
  const profileDataFile = getOrcaProfileDataFile(activeProfile.id, userDataPath)
  let hasRetainedProfileStateAuthority = false
  try {
    hasRetainedProfileStateAuthority =
      hasProfileStateAuthorityMarker(profileDatabaseFile) ||
      profileStateJsonExportPaths(profileDataFile).length > 0 ||
      profileStateDatabaseBackups(profileDatabaseFile).length > 0
  } catch {
    // An unreadable profile directory must never trigger a fallback copy of legacy state.
    hasRetainedProfileStateAuthority = true
  }
  if (
    activeProfile.id === DEFAULT_LOCAL_ORCA_PROFILE_ID &&
    !hasOrcaProfileStateDatabase(activeProfile.id, userDataPath) &&
    !hasRetainedProfileStateAuthority
  ) {
    copyLegacyStateToProfile(userDataPath, activeProfile.id)
  }

  if (shouldWriteIndex) {
    writeProfileIndex(indexPath, index)
  }

  if (ownedState) {
    ownedState.ensuredProfileId = activeProfile.id
  }

  return buildActiveOrcaProfileState(index, activeProfile, userDataPath)
}

export function getOrcaProfileListState(
  userDataPath = getProfileUserDataPath()
): OrcaProfileListState {
  const { index } = ensureActiveOrcaProfile(userDataPath)
  return {
    activeProfileId: index.activeProfileId,
    profiles: index.profiles
  }
}

export async function createLocalOrcaProfile(
  args: CreateLocalOrcaProfileArgs = {},
  userDataPath = getProfileUserDataPath(),
  initialize?: (profileId: string) => void | Promise<void>
): Promise<CreateLocalOrcaProfileResult> {
  const id = `local-${randomUUID()}`
  // Publish only initialized profiles, and read the latest index after the await.
  await initialize?.(id)
  const index = loadOrCreateProfileIndex(userDataPath)
  const now = Date.now()
  const name = sanitizeProfileName(args.name)
  const profile: OrcaProfileSummary = {
    id,
    name,
    avatar: {
      kind: 'initials',
      initials: (
        name.match(/[A-Za-z0-9]/)?.[0] ?? DEFAULT_LOCAL_ORCA_PROFILE_NAME[0]
      ).toUpperCase(),
      color: 'neutral'
    },
    kind: 'local',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now
  }
  const profiles = [...index.profiles, profile]
  mkdirSync(getOrcaProfileDirectory(id, userDataPath), { recursive: true })
  writeProfileIndex(getOrcaProfileIndexPath(userDataPath), { ...index, profiles })
  return { activeProfileId: index.activeProfileId, profiles, profile }
}

export function setActiveOrcaProfile(
  profileId: string,
  userDataPath = getProfileUserDataPath()
): OrcaProfileListState {
  const index = loadOrCreateProfileIndex(userDataPath)
  const now = Date.now()
  let found = false
  const profiles = index.profiles.map((profile) => {
    if (profile.id !== profileId) {
      return profile
    }
    found = true
    return {
      ...profile,
      updatedAt: now,
      lastOpenedAt: now
    }
  })
  if (!found) {
    throw new Error('unknown_orca_profile')
  }
  const nextIndex: OrcaProfileIndex = {
    ...index,
    activeProfileId: profileId,
    profiles
  }
  mkdirSync(getOrcaProfileDirectory(profileId, userDataPath), { recursive: true })
  // A sign-in still in flight belongs to the profile being left.
  supersedeCloudConnectAttempts()
  writeProfileIndex(getOrcaProfileIndexPath(userDataPath), nextIndex)
  return {
    activeProfileId: nextIndex.activeProfileId,
    profiles: nextIndex.profiles
  }
}
