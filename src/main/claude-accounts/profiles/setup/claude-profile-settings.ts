import { createHash, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  publishFileWithoutOverwrite,
  writeFileAtomically
} from '../../../filesystem/atomic-file-publication'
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

// Digests, not values, so proxy keys in settings are not stored a second time.
function digestSettings(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, digestValue(entry)]))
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
    // Missing in account while unchanged in personal settings (or without a record) is an account-only deletion.
    if (!last || (Object.hasOwn(last, key) && last[key] === digestValue(value))) {
      return true
    }
  }
  return false
}

function writePreLinkBackupOnce(backupPath: string, rawBytes: Buffer): void {
  mkdirSync(dirname(backupPath), { recursive: true })
  const staged = `${backupPath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(staged, rawBytes, { flag: 'wx', mode: 0o600 })
    // Atomic publish without overwrite: an interrupted write never leaves a truncated backup.
    publishFileWithoutOverwrite(staged, backupPath)
  } finally {
    rmSync(staged, { force: true })
  }
}

function replaceWithSymlinkAtomically(source: string, target: string): void {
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
 * Migrates existing regular-file copies and keeps a one-time backup of account-only edits beside
 * the profile marker, without writing into the user's ~/.claude/settings.json.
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
      // Dangling symlink: replace with the live source link.
      replaceWithSymlinkAtomically(source, target)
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
    const lastSync = readClaudeProfileObject(record)
    let planned: { rawBytes: Buffer; needsBackup: boolean } | undefined
    let linked = false
    // Re-read before replacing so a concurrent account save is captured in the backup.
    for (let reads = 0; reads < 4 && !linked; reads++) {
      let rawBytes: Buffer
      try {
        rawBytes = readFileSync(target)
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          throw new ClaudeProfileSurfaceError(
            'unreadable',
            'Profile Claude settings are unreadable'
          )
        }
        replaceWithSymlinkAtomically(source, target)
        rmSync(record, { force: true })
        return 'linked'
      }
      if (planned?.rawBytes.equals(rawBytes)) {
        if (planned.needsBackup) {
          writePreLinkBackupOnce(join(dirname(record), PRE_LINK_BACKUP_FILENAME), planned.rawBytes)
        }
        replaceWithSymlinkAtomically(source, target)
        rmSync(record, { force: true })
        linked = true
        continue
      }
      const text = rawBytes.toString('utf8')
      let current: ClaudeProfileRead<Record<string, unknown>>
      try {
        const parsed: unknown = JSON.parse(text)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new SyntaxError('Expected a profile JSON object')
        }
        current = { kind: 'present', value: parsed as Record<string, unknown> }
      } catch (error) {
        current = { kind: 'unavailable', error, text }
      }
      planned = { rawBytes, needsBackup: hasAccountOnlyEdits(defaults, current, lastSync) }
    }
    if (!linked) {
      throw new ClaudeProfileSurfaceError('locked', 'Profile Claude settings kept changing')
    }
    return 'linked'
  }

  replaceWithSymlinkAtomically(source, target)
  rmSync(record, { force: true })
  return 'linked'
}

function mergeSettings(
  defaults: Record<string, unknown>,
  digests: Record<string, string>,
  current: ClaudeProfileRead<Record<string, unknown>>,
  lastSync: ClaudeProfileRead<Record<string, unknown>>
): Record<string, unknown> {
  if (current.kind !== 'present') {
    return { ...defaults }
  }
  // Without a record the default home wins whole, as every sync did before records.
  let settings = { ...defaults }
  if (lastSync.kind === 'present') {
    const last = lastSync.value
    settings = { ...current.value }
    for (const key of new Set([...Object.keys(digests), ...Object.keys(last)])) {
      if (last[key] === digests[key]) {
        continue
      }
      if (Object.hasOwn(defaults, key)) {
        settings[key] = defaults[key]
      } else {
        delete settings[key]
      }
    }
  }
  return settings
}

/**
 * Apply each top-level key the default home changed since the last sync, and keep the rest of
 * the profile copy so settings Claude saves there itself, like `/model`, survive the next launch.
 */
export function syncClaudeProfileSettings(
  source: string,
  target: string,
  record: string
): ClaudeProfileSurfaceOutcome {
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return 'user-owned'
  }
  const input = readClaudeProfileObject(source)
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
  }
  const defaults = input.kind === 'present' ? input.value : {}
  const lastSync = readClaudeProfileObject(record)
  const digests = digestSettings(defaults)
  let outcome: ClaudeProfileSurfaceOutcome | undefined
  let planned: { read: string; settings: Record<string, unknown> } | undefined
  // Write only once a fresh read matches the merge's input, so a save made meanwhile is merged too.
  for (let reads = 0; reads < 4 && !outcome; reads++) {
    const current = readClaudeProfileObject(target)
    // Replace a copy that does not parse, but never one that could not be read.
    if (current.kind === 'unavailable' && !(current.error instanceof SyntaxError)) {
      throw new ClaudeProfileSurfaceError('unreadable', 'Profile Claude settings are unreadable')
    }
    const read =
      current.kind === 'present'
        ? JSON.stringify(current.value)
        : current.kind === 'absent'
          ? ''
          : `unparsed:${current.text}`
    if (planned?.read === read) {
      writeFileAtomically(target, `${JSON.stringify(planned.settings, null, 2)}\n`, {
        mode: input.kind === 'present' ? statSync(source).mode & 0o777 : 0o600
      })
      outcome = 'synced'
      continue
    }
    const settings = mergeSettings(defaults, digests, current, lastSync)
    const unchanged =
      current.kind === 'present'
        ? JSON.stringify(settings) === read
        : current.kind === 'absent' && input.kind === 'absent'
    if (unchanged) {
      outcome = 'unchanged'
    }
    planned = { read, settings }
  }
  if (!outcome) {
    throw new ClaudeProfileSurfaceError('locked', 'Profile Claude settings kept changing')
  }
  if (
    JSON.stringify(digests) !== JSON.stringify(lastSync.kind === 'present' ? lastSync.value : null)
  ) {
    writeFileAtomically(record, `${JSON.stringify(digests)}\n`, { mode: 0o600 })
  }
  return outcome
}
