import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { publishProfileStateDatabase } from '../database/profile-state-database-publication'
import { ensureProfileStateAuthorityMarker } from '../database/profile-state-authority-marker'
import type { ProfileStateAuthorityInitialState } from '../../loading-store/profile-writing/profile-state-authority'
import { openProfileStateDatabase } from '../database/profile-state-database'
import { isSqliteAvailable as isProfileStateSqliteAvailable } from '../../../sqlite/sync-database'
import { ProfileStateDatabaseOpenError } from '../database/profile-state-database-errors'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import { ProfileStateDocumentCorruptionError } from '../documents/profile-state-document-validation'
import {
  planProfileStateSectionRepair,
  type ProfileStateRepairSection
} from '../recovery/profile-state-section-repair'
import { migrateProfileStateToSqlite } from './profile-state-migration'
import { prepareLegacyProfileState } from '../legacy-json/profile-state-legacy-import'
import {
  assertProfileStateCanInitialize,
  ProfileStateAuthorityBootstrapError,
  ProfileStateRecoveryRequiredError
} from '../recovery/profile-state-recovery-required'

import {
  classifyProfileStateStorage,
  profileStateDatabaseFiles,
  type ProfileStateStorageClassification
} from '../database/profile-state-storage-classification'

export type ProfileStateAuthorityBootstrapResult = {
  classification: ProfileStateStorageClassification
  migrated: boolean
} & (
  | {
      authority: ProfileStateSqliteAuthority
      initialState: ProfileStateAuthorityInitialState<ProfileStateSqliteAuthority>
    }
  | { authority: undefined; initialState?: never }
)

export type ProfileStateAuthorityBootstrapOptions = {
  userDataPath?: string
  dataFile: string
  databaseFile: string
  profileId: string
  /** Admit empty profiles before their first Store write. */
  allowEmptyProfileState?: boolean
  /** Skip main-thread quick_check only when a worker gates publication on its own check. */
  verifyBootstrapReadIntegrity?: boolean
}

export function bootstrapProfileStateAuthority(
  options: ProfileStateAuthorityBootstrapOptions
): ProfileStateAuthorityBootstrapResult {
  const classification = classifyProfileStateStorage(options.dataFile, options.databaseFile)
  if (classification === 'neither' && options.allowEmptyProfileState !== true) {
    return { classification, authority: undefined, migrated: false }
  }
  if (!isProfileStateSqliteAvailable()) {
    if (classification === 'neither' || classification === 'json-only') {
      return { classification, authority: undefined, migrated: false }
    }
    throw new ProfileStateAuthorityBootstrapError(
      'SQLite profile state is present but this runtime cannot validate it'
    )
  }
  if (classification === 'json-only' || classification === 'neither') {
    assertProfileStateCanInitialize(options)
  }
  if (classification === 'json-only') {
    return migrateJsonOnlyProfile(options)
  }
  if (classification === 'neither') {
    mkdirSync(dirname(options.databaseFile), { recursive: true })
    createEmptyProfileStateDatabase(options)
  } else if (classification === 'sqlite-only' && !existsSync(options.databaseFile)) {
    throw new ProfileStateAuthorityBootstrapError(
      'SQLite profile state has an orphaned database sidecar'
    )
  }

  const authority = new ProfileStateSqliteAuthority(options.databaseFile, options.profileId, {
    verifyBootstrapReadIntegrity: options.verifyBootstrapReadIntegrity
  })
  try {
    const initialState =
      classification === 'both'
        ? authority.readAcceptedState(readFileSync(options.dataFile, 'utf8'))
        : authority.readInitialState()
    if (initialState === undefined) {
      throw new ProfileStateAuthorityBootstrapError(
        'Profile state has both JSON and SQLite storage without a matching acceptance marker',
        'diverged-json'
      )
    }
    if (options.verifyBootstrapReadIntegrity !== false) {
      ensureProfileStateAuthorityMarker(options.databaseFile)
    }
    return { classification, authority, initialState, migrated: false }
  } catch (error) {
    authority.close()
    if (
      error instanceof ProfileStateAuthorityBootstrapError ||
      (error instanceof ProfileStateDatabaseOpenError &&
        (error.code === 'newer-schema' || error.code === 'wal-shared-memory-unavailable'))
    ) {
      throw error
    }
    throw new ProfileStateRecoveryRequiredError(
      options,
      error,
      error instanceof ProfileStateDocumentCorruptionError
        ? findRepairableSections(options)
        : undefined
    )
  }
}

/** Diagnostic failure retains whole-file recovery guidance. */
function findRepairableSections(
  options: ProfileStateAuthorityBootstrapOptions
): readonly ProfileStateRepairSection[] | undefined {
  try {
    return planProfileStateSectionRepair(options)?.sections
  } catch (error) {
    console.warn('[profile-state] Could not tell which profile sections are damaged:', error)
    return undefined
  }
}

function createEmptyProfileStateDatabase({
  dataFile,
  databaseFile,
  profileId
}: ProfileStateAuthorityBootstrapOptions): void {
  const temporaryDatabaseFile = `${databaseFile}.empty.${process.pid}.${randomUUID()}.tmp`
  let published = false
  try {
    const opened = openProfileStateDatabase(temporaryDatabaseFile, profileId)
    opened.db.close()
    if (classifyProfileStateStorage(dataFile, databaseFile) !== 'neither') {
      throw new ProfileStateAuthorityBootstrapError(
        'Profile state storage changed while creating an empty database'
      )
    }
    assertProfileStateCanInitialize({ dataFile, databaseFile, profileId })
    if (!publishProfileStateDatabase(temporaryDatabaseFile, databaseFile)) {
      throw new ProfileStateAuthorityBootstrapError(
        'Profile state storage changed while creating an empty database'
      )
    }
    published = true
  } finally {
    if (!published) {
      for (const path of profileStateDatabaseFiles(temporaryDatabaseFile)) {
        rmSync(path, { force: true })
      }
    }
  }
}

function migrateJsonOnlyProfile(
  options: ProfileStateAuthorityBootstrapOptions
): ProfileStateAuthorityBootstrapResult {
  const rawJson = readFileSync(options.dataFile, 'utf8')
  const { prepared, unboundPaneAliases } = prepareLegacyProfileState(options.dataFile, rawJson)
  const migrated = migrateProfileStateToSqlite({
    ...options,
    expectedLegacyJson: rawJson,
    serializedState: prepared.json
  })
  prepared.commit()
  return {
    classification: 'json-only',
    ...migrated,
    initialState: { ...migrated.initialState, unboundPaneAliases },
    migrated: true
  }
}
