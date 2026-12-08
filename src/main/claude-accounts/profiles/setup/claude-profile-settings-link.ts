import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { publishFileWithoutOverwrite } from '../../../filesystem/atomic-file-publication'
import { readClaudeProfileObject } from '../claude-profile-paths'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'

const PRE_LINK_BACKUP_FILENAME = 'settings-before-link.json'

function replaceDanglingSymlinkAtomically(source: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true })
  const tmpLink = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    // Link the source path so later user symlink changes are followed.
    symlinkSync(source, tmpLink, 'file')
    renameSync(tmpLink, target)
  } finally {
    rmSync(tmpLink, { force: true })
  }
}

function createSettingsSymlink(source: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true })
  try {
    symlinkSync(source, target, 'file')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new ClaudeProfileSurfaceError('locked', 'Profile Claude settings changed during link')
    }
    throw error
  }
}

function nextPreLinkBackupPath(record: string): string {
  const dir = dirname(record)
  const primary = join(dir, PRE_LINK_BACKUP_FILENAME)
  return lstatIfPresent(primary)
    ? join(dir, `settings-before-link-${randomUUID().slice(0, 8)}.json`)
    : primary
}

function migrateSettingsCopyToLink(
  source: string,
  target: string,
  record: string
): ClaudeProfileSurfaceOutcome {
  try {
    readFileSync(target)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw new ClaudeProfileSurfaceError('unreadable', 'Profile Claude settings are unreadable')
    }
    createSettingsSymlink(source, target)
    rmSync(record, { force: true })
    return 'linked'
  }
  const backupPath = nextPreLinkBackupPath(record)
  mkdirSync(dirname(backupPath), { recursive: true })
  // Move target itself to backupPath so it keeps the original inode (captures open-fd writes, zero ENOSPC).
  renameSync(target, backupPath)
  try {
    chmodSync(backupPath, 0o600)
    createSettingsSymlink(source, target)
    rmSync(record, { force: true })
    return 'linked'
  } catch (error) {
    try {
      if (publishFileWithoutOverwrite(backupPath, target)) {
        // Drop the backup link once restored so target and backupPath never share hard-linked names.
        rmSync(backupPath, { force: true })
      }
    } catch {
      // Keep backupPath intact on disk if restore fails.
    }
    throw error
  }
}

export function isClaudeProfileSettingsLinkedTo(source: string, target: string): boolean {
  if (!lstatIfPresent(target)?.isSymbolicLink()) {
    return false
  }
  try {
    return realpathSync(target) === realpathSync(source)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return false
    }
    try {
      return resolve(dirname(target), readlinkSync(target)) === resolve(source)
    } catch {
      return false
    }
  }
}

/**
 * Link the profile's settings.json to the user's personal settings.json on POSIX (macOS/Linux/WSL).
 * Migrates existing regular-file copies by moving them to a one-time 0600 backup beside the
 * profile marker, without writing into the user's ~/.claude/settings.json.
 */
export function linkClaudeProfileSettings(
  source: string,
  target: string,
  record: string
): ClaudeProfileSurfaceOutcome {
  let canonicalSource: string
  try {
    canonicalSource = realpathSync(source)
    if (!statSync(canonicalSource).isFile()) {
      throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are not a file')
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'absent'
    }
    if (error instanceof ClaudeProfileSurfaceError) {
      throw error
    }
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
  }

  const entry = lstatIfPresent(target)
  if (entry?.isSymbolicLink()) {
    try {
      if (realpathSync(target) === canonicalSource) {
        rmSync(record, { force: true })
        return 'unchanged'
      }
      return 'user-owned'
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      replaceDanglingSymlinkAtomically(source, target)
      rmSync(record, { force: true })
      return 'linked'
    }
  }

  if (entry) {
    if (!entry.isFile()) {
      return 'user-owned'
    }
    if (readClaudeProfileObject(source).kind === 'unavailable') {
      throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
    }
    return migrateSettingsCopyToLink(source, target, record)
  }

  createSettingsSymlink(source, target)
  rmSync(record, { force: true })
  return 'linked'
}
