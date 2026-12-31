/**
 * The journal of a UNC Windows-drive project conversion: `wsl-drive-unc-conversions/<id>.json`
 * beside the profile. Written once the scope's panes are asleep, and read at the next startup,
 * before the profile loads, which runs the conversion. Its own directory, so an older build never
 * reads it as a move.
 *
 * - `prepared`: nothing outside the journal changed yet; a failed profile rewrite drops the record.
 * - `profile-rewritten`: the profile names the drive paths; the other stores only go forward.
 */
import type { WslDriveUncWorktreeLink } from '#shared/wsl-move/wsl-drive-unc-conversion-types'
import { createMigrationJournalDirectory } from '../../persistence/migrating-orcad-catalog/cutover-journals/migration-journal-directory'
import { isPlainRecord } from '#shared/validation/plain-record'
import { isNonEmptyString } from '#shared/validation/non-empty-string'

export const WSL_DRIVE_UNC_CONVERSION_PHASES = ['prepared', 'profile-rewritten'] as const
export type WslDriveUncConversionPhase = (typeof WSL_DRIVE_UNC_CONVERSION_PHASES)[number]

export type WslDriveUncConversion = {
  version: 1
  migrationId: string
  /** The profile the conversion rewrites; null in a journal written before it was recorded. */
  profileId: string | null
  distro: string
  repoIds: string[]
  folderWorkspaceIds: string[]
  /** The converting projects' folders, as UNC paths, for a spawn that names no workspace. */
  rootPaths: string[]
  phase: WslDriveUncConversionPhase
  /** Old → new worktree ids, from the profile rewrite; empty before it. */
  worktreeIds: [string, string][]
  /** WSL Git worktree links to rewrite to drive paths after the profile commit; absent in older journals. */
  worktreeLinks?: WslDriveUncWorktreeLink[]
  /** When a startup first left a link pair pending; the step is dropped a week later. */
  worktreeLinksPendingSince?: string
  /** The stores outside the profile already converted, so a resumed run skips them. */
  rewrittenStores: string[]
  createdAt: string
  updatedAt: string
}

export class WslDriveUncConversionJournalUnreadableError extends Error {
  constructor(detail: string) {
    super(`The Windows-drive conversion journal cannot be read: ${detail}`)
    this.name = 'WslDriveUncConversionJournalUnreadableError'
  }
}

const changeListeners = new Set<(userDataPath: string) => void>()

/** Runs after every durable write or removal; returns the unsubscribe. */
export function onWslDriveUncConversionJournalChange(
  listener: (userDataPath: string) => void
): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

const journals = createMigrationJournalDirectory({
  directoryName: 'wsl-drive-unc-conversions',
  maxFileBytes: 4 * 1024 * 1024,
  parse: parseWslDriveUncConversion,
  unreadable: (detail) => new WslDriveUncConversionJournalUnreadableError(detail),
  onChange: (userDataPath) => {
    for (const listener of changeListeners) {
      listener(userDataPath)
    }
  }
})

export function listWslDriveUncConversions(userDataPath: string): WslDriveUncConversion[] {
  return journals.list(userDataPath).map((record) => structuredClone(record))
}

/** A profile's conversions; one journaled before profiles were recorded counts for every profile. */
export function listWslDriveUncConversionsForProfile(
  userDataPath: string,
  profileId: string
): WslDriveUncConversion[] {
  return listWslDriveUncConversions(userDataPath).filter(
    (record) => record.profileId === null || record.profileId === profileId
  )
}

export function mayHaveWslDriveUncConversions(userDataPath: string, profileId: string): boolean {
  try {
    return journals
      .list(userDataPath)
      .some((record) => record.profileId === null || record.profileId === profileId)
  } catch {
    // Let startup handle unreadable journals through its normal recovery path.
    return true
  }
}

export function writeWslDriveUncConversion(
  userDataPath: string,
  record: WslDriveUncConversion
): void {
  journals.write(userDataPath, record)
}

export function removeWslDriveUncConversion(userDataPath: string, migrationId: string): void {
  journals.remove(userDataPath, migrationId)
}

function parseWslDriveUncConversion(value: unknown): WslDriveUncConversion {
  if (
    !isPlainRecord(value) ||
    value.version !== 1 ||
    !isNonEmptyString(value.migrationId) ||
    !isNonEmptyString(value.distro) ||
    !isTextList(value.repoIds) ||
    !isTextList(value.folderWorkspaceIds) ||
    !isTextList(value.rootPaths) ||
    !WSL_DRIVE_UNC_CONVERSION_PHASES.some((phase) => phase === value.phase) ||
    !Array.isArray(value.worktreeIds) ||
    !value.worktreeIds.every(
      (pair) => Array.isArray(pair) && pair.length === 2 && pair.every(isNonEmptyString)
    ) ||
    (value.worktreeLinks !== undefined && !isWorktreeLinkList(value.worktreeLinks)) ||
    !isTextList(value.rewrittenStores) ||
    !isNonEmptyString(value.createdAt) ||
    !isNonEmptyString(value.updatedAt)
  ) {
    throw new Error('wsl_drive_unc_conversion_malformed')
  }
  return {
    version: 1,
    migrationId: value.migrationId,
    profileId: isNonEmptyString(value.profileId) ? value.profileId : null,
    distro: value.distro,
    repoIds: [...value.repoIds],
    folderWorkspaceIds: [...value.folderWorkspaceIds],
    rootPaths: [...value.rootPaths],
    phase: WSL_DRIVE_UNC_CONVERSION_PHASES.find((phase) => phase === value.phase) ?? 'prepared',
    worktreeIds: value.worktreeIds.map((pair: [string, string]) => [pair[0], pair[1]]),
    ...(isWorktreeLinkList(value.worktreeLinks)
      ? { worktreeLinks: structuredClone(value.worktreeLinks) }
      : {}),
    ...(isNonEmptyString(value.worktreeLinksPendingSince)
      ? { worktreeLinksPendingSince: value.worktreeLinksPendingSince }
      : {}),
    rewrittenStores: [...value.rewrittenStores],
    createdAt: value.createdAt,
    updatedAt: value.updatedAt
  }
}

function isLinkSide(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    isNonEmptyString(value.file) &&
    isNonEmptyString(value.from) &&
    isNonEmptyString(value.to)
  )
}

export function isWorktreeLinkList(value: unknown): value is WslDriveUncWorktreeLink[] {
  return (
    Array.isArray(value) &&
    value.every(
      (link) =>
        isPlainRecord(link) &&
        isLinkSide(link.record) &&
        (link.worktree === null || isLinkSide(link.worktree))
    )
  )
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isNonEmptyString)
}
