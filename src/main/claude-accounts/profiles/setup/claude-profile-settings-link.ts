import { createHash, randomUUID } from 'node:crypto'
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
import { readClaudeProfileObject, type ClaudeProfileRead } from '../claude-profile-paths'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'

const PRE_LINK_BACKUP_FILENAME = 'settings-before-link.json'

function digestValue(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function hasAccountOnlyEdits(
  defaults: Record<string, unknown>,
  current: ClaudeProfileRead<Record<string, unknown>>,
  lastSync: ClaudeProfileRead<Record<string, unknown>>
): boolean {
  if (current.kind === 'unavailable') {
    return Boolean(current.text?.trim())
  }
  if (current.kind !== 'present') {
    return false
  }
  const last = lastSync.kind === 'present' ? lastSync.value : null
  for (const [key, value] of Object.entries(current.value)) {
    if (Object.hasOwn(defaults, key) && JSON.stringify(defaults[key]) === JSON.stringify(value)) {
      continue
    }
    if (last && Object.hasOwn(last, key) && last[key] === digestValue(value)) {
      continue
    }
    return true
  }
  for (const [key, value] of Object.entries(defaults)) {
    if (Object.hasOwn(current.value, key)) {
      continue
    }
    if (!last || (Object.hasOwn(last, key) && last[key] === digestValue(value))) {
      return true
    }
  }
  return false
}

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

function promoteToBackup(staged: string, backupPath: string): void {
  chmodSync(staged, 0o600)
  renameSync(staged, backupPath)
}

function parseProfileObjectBytes(rawBytes: Buffer): ClaudeProfileRead<Record<string, unknown>> {
  const text = rawBytes.toString('utf8')
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new SyntaxError('Expected a profile JSON object')
    }
    return { kind: 'present', value: parsed as Record<string, unknown> }
  } catch (error) {
    return { kind: 'unavailable', error, text }
  }
}

function migrateSettingsCopyToLink(
  source: string,
  target: string,
  record: string,
  defaults: Record<string, unknown>,
  lastSync: ClaudeProfileRead<Record<string, unknown>>
): ClaudeProfileSurfaceOutcome {
  const backupPath = join(dirname(record), PRE_LINK_BACKUP_FILENAME)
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
  const staged = `${backupPath}.${process.pid}.${randomUUID()}.migrating.tmp`
  mkdirSync(dirname(staged), { recursive: true })
  let moved = false
  let promoted = false
  let linked = false
  try {
    renameSync(target, staged)
    moved = true
    const rawBytes = readFileSync(staged)
    if (hasAccountOnlyEdits(defaults, parseProfileObjectBytes(rawBytes), lastSync)) {
      // Rename staged itself so backupPath keeps the original inode (captures open-fd writes, no ENOSPC).
      promoteToBackup(staged, backupPath)
      promoted = true
    }
    createSettingsSymlink(source, target)
    linked = true
    if (!promoted && !readFileSync(staged).equals(rawBytes)) {
      promoteToBackup(staged, backupPath)
      promoted = true
    }
    rmSync(record, { force: true })
    return 'linked'
  } finally {
    if (moved && !promoted) {
      if (linked) {
        rmSync(staged, { force: true })
      } else {
        try {
          publishFileWithoutOverwrite(staged, target)
          rmSync(staged, { force: true })
        } catch {
          // Keep staged on disk so the sole surviving copy is never deleted on restore failure.
        }
      }
    } else if (promoted && !linked) {
      try {
        publishFileWithoutOverwrite(backupPath, target)
      } catch {
        // Backup remains intact at backupPath.
      }
    }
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
 * Migrates existing regular-file copies and keeps a backup of account-only edits beside the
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
    const input = readClaudeProfileObject(source)
    if (input.kind === 'unavailable') {
      throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
    }
    const defaults = input.kind === 'present' ? input.value : {}
    return migrateSettingsCopyToLink(
      source,
      target,
      record,
      defaults,
      readClaudeProfileObject(record)
    )
  }

  createSettingsSymlink(source, target)
  rmSync(record, { force: true })
  return 'linked'
}
