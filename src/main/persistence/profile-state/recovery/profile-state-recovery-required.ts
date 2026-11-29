import { existsSync } from 'node:fs'
import { hasStateBackup } from '../legacy-json/profile-state-legacy-backup-path'
import { profileStateJsonExportPaths } from '../legacy-json/profile-state-export-path'
import { profileStateDatabaseBackups } from '../backup/profile-state-backup-path'
import { hasProfileStateAuthorityMarker } from '../database/profile-state-authority-marker'
import type { ProfileStateRepairSection } from './profile-state-section-repair'
import { profileStateSectionLabels } from './profile-state-section-labels'

type ProfileStateRecoveryLocation = {
  dataFile: string
  databaseFile: string
  profileId: string
}

export class ProfileStateAuthorityBootstrapError extends Error {
  readonly code = 'ambiguous-profile-state' as const

  /** Readable divergent copies allow a startup choice. */
  constructor(
    message: string,
    readonly divergence?: 'diverged-json'
  ) {
    super(message)
    this.name = 'ProfileStateAuthorityBootstrapError'
  }
}

/** Never establish a new authority over evidence that the primary was lost. */
export function assertProfileStateCanInitialize(options: ProfileStateRecoveryLocation): void {
  assertNoRetainedProfileStateExports(options)
  if (!existsSync(options.dataFile) && hasStateBackup(options.dataFile)) {
    throw new ProfileStateAuthorityBootstrapError(
      `Legacy profile JSON is missing while its .bak.0–.bak.4 backups remain. Stop Kairo and restore a selected backup to ${options.dataFile} before reopening.`
    )
  }
}

export class ProfileStateRecoveryRequiredError extends Error {
  readonly code = 'profile-state-recovery-required' as const
  readonly dataFile: string
  readonly databaseFile: string
  readonly exportPaths: readonly string[]
  readonly backupPaths: readonly string[]
  readonly profileId: string
  /** Confined damage permits preserving the other sections. */
  readonly repairableSections?: readonly ProfileStateRepairSection[]

  constructor(
    options: ProfileStateRecoveryLocation,
    cause: unknown,
    repairableSections?: readonly ProfileStateRepairSection[]
  ) {
    super(
      repairableSections
        ? `Damaged profile sections: ${profileStateSectionLabels(repairableSections.map(({ domain }) => domain)).join(', ')}; run \`orca profile state rollback --repair --profile-id ${options.profileId}\` to repair only those sections`
        : `SQLite profile state could not be read; choose a retained backup or JSON export to recover the profile`,
      { cause }
    )
    this.name = 'ProfileStateRecoveryRequiredError'
    this.dataFile = options.dataFile
    this.databaseFile = options.databaseFile
    this.profileId = options.profileId
    if (repairableSections) {
      this.repairableSections = repairableSections
    }
    // Directory permission errors must not hide typed recovery guidance or canonical paths.
    try {
      this.exportPaths = profileStateJsonExportPaths(options.dataFile)
    } catch {
      this.exportPaths = []
    }
    try {
      this.backupPaths = profileStateDatabaseBackups(options.databaseFile).map(({ path }) => path)
    } catch {
      this.backupPaths = []
    }
  }
}

/** Retained authority evidence rules out treating missing SQLite as a fresh profile. */
export function assertNoRetainedProfileStateExports(options: ProfileStateRecoveryLocation): void {
  let hasRetainedEvidence: boolean
  try {
    hasRetainedEvidence =
      hasProfileStateAuthorityMarker(options.databaseFile) ||
      profileStateJsonExportPaths(options.dataFile).length > 0 ||
      profileStateDatabaseBackups(options.databaseFile).length > 0
  } catch {
    throw new ProfileStateRecoveryRequiredError(
      options,
      new Error('Could not inspect retained profile state authority evidence')
    )
  }
  if (hasRetainedEvidence) {
    throw new ProfileStateRecoveryRequiredError(
      options,
      new Error('SQLite profile state is missing while retained authority evidence exists')
    )
  }
}
