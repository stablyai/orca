import { randomUUID } from 'node:crypto'
import { lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import type { ClaudeProfileSettingsWrite } from './claude-profile-settings-digests'

type FileSnapshot =
  | { kind: 'file'; bytes: Buffer; mode: number }
  | { kind: 'absent' }
  | { kind: 'skip' }

export type ClaudeProfileSettingsSnapshot = {
  settingsPath: string
  syncPath: string
  settings: FileSnapshot
  sync: FileSnapshot
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function snapshotFile(path: string): Promise<FileSnapshot> {
  try {
    const info = await lstat(path)
    return info.isFile()
      ? { kind: 'file', bytes: await readFile(path), mode: info.mode & 0o777 }
      : { kind: 'skip' }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'absent' } : { kind: 'skip' }
  }
}

async function writeAtomically(path: string, bytes: Buffer | string, mode: number): Promise<void> {
  const staged = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(staged, bytes, { mode: mode || 0o600 })
    await renameFileWithWindowsRetryAsync(staged, path)
  } finally {
    await rm(staged, { force: true })
  }
}

async function restoreFile(path: string, snapshot: FileSnapshot): Promise<boolean> {
  if (snapshot.kind === 'skip') {
    return true
  }
  try {
    if (snapshot.kind === 'absent') {
      await rm(path, { force: true })
      return true
    }
    if ((await readFile(path).catch(() => null))?.equals(snapshot.bytes)) {
      return true
    }
    await writeAtomically(path, snapshot.bytes, snapshot.mode)
    return true
  } catch {
    return false
  }
}

/** Undo only the keys this attempt changed, preserving newer account-local edits saved meanwhile. */
function undoRecordChanges(
  live: Record<string, unknown>,
  before: Record<string, unknown>,
  after: Record<string, unknown>
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...live }
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const hadBefore = Object.hasOwn(before, key)
    const hadAfter = Object.hasOwn(after, key)
    if (hadBefore === hadAfter && JSON.stringify(before[key]) === JSON.stringify(after[key])) {
      continue
    }
    const hasLive = Object.hasOwn(live, key)
    // A record this attempt created reconciles against {} so a running Claude's keys survive.
    const beforeChild = hadBefore ? before[key] : {}
    if (
      hadAfter &&
      hasLive &&
      isPlainRecord(beforeChild) &&
      isPlainRecord(after[key]) &&
      isPlainRecord(live[key])
    ) {
      const reconciled = undoRecordChanges(live[key], beforeChild, after[key])
      if (!hadBefore && Object.keys(reconciled).length === 0) {
        delete next[key]
      } else {
        next[key] = reconciled
      }
      continue
    }
    const liveMatchesAfter =
      hasLive === hadAfter && (!hasLive || JSON.stringify(live[key]) === JSON.stringify(after[key]))
    if (!liveMatchesAfter) {
      continue
    }
    if (hadBefore) {
      next[key] = before[key]
    } else {
      delete next[key]
    }
  }
  return next
}

async function reconcileSettingsFile(
  path: string,
  snapshot: FileSnapshot,
  write: ClaudeProfileSettingsWrite
): Promise<boolean> {
  if (!write.after) {
    return true
  }
  const mode = snapshot.kind === 'file' ? snapshot.mode : 0o600
  let planned: { raw: Buffer; next: Record<string, unknown> } | undefined
  for (let reads = 0; reads < 4; reads++) {
    let raw: Buffer
    try {
      const info = await lstat(path)
      if (!info.isFile()) {
        return true
      }
      raw = await readFile(path)
    } catch (error) {
      return isDefinitiveAbsence(error)
    }
    if (write.before === null && write.afterBytes && raw.equals(write.afterBytes)) {
      if (snapshot.kind === 'absent') {
        await rm(path, { force: true })
        return true
      }
      if (snapshot.kind === 'file') {
        await writeAtomically(path, snapshot.bytes, snapshot.mode)
        return true
      }
    }
    let parsed: unknown
    try {
      parsed = parseJsonWithoutByteOrderMark(raw.toString('utf8'))
    } catch {
      return false
    }
    if (!isPlainRecord(parsed)) {
      return false
    }
    if (planned && raw.equals(planned.raw)) {
      if (
        write.before === null &&
        snapshot.kind === 'absent' &&
        Object.keys(planned.next).length === 0
      ) {
        await rm(path, { force: true })
        return true
      }
      await writeAtomically(path, `${JSON.stringify(planned.next, null, 2)}\n`, mode)
      return true
    }
    const next = undoRecordChanges(parsed, write.before ?? {}, write.after)
    if (
      JSON.stringify(next) === JSON.stringify(parsed) &&
      !(write.before === null && snapshot.kind === 'absent' && Object.keys(next).length === 0)
    ) {
      return true
    }
    planned = { raw, next }
  }
  return false
}

/** Capture profile settings and sync digests before a folder switch so rollback restores overrides. */
export async function snapshotClaudeProfileSettings(
  profileHome: string
): Promise<ClaudeProfileSettingsSnapshot> {
  const settingsPath = join(profileHome, 'settings.json')
  const syncPath = join(dirname(profileHome), 'settings-sync.json')
  const [settings, sync] = await Promise.all([snapshotFile(settingsPath), snapshotFile(syncPath)])
  return { settingsPath, syncPath, settings, sync }
}

/** Undo only this attempt's settings writes while preserving newer account-local edits. */
export async function restoreClaudeProfileSettings(
  snapshot: ClaudeProfileSettingsSnapshot | null,
  write: ClaudeProfileSettingsWrite | null
): Promise<boolean> {
  if (!snapshot || !write) {
    return true
  }
  try {
    const settingsOk = await reconcileSettingsFile(snapshot.settingsPath, snapshot.settings, write)
    const syncOk = write.wroteSync ? await restoreFile(snapshot.syncPath, snapshot.sync) : true
    return settingsOk && syncOk
  } catch {
    return false
  }
}
