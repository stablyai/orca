import { randomUUID } from 'node:crypto'
import { lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'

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
    const staged = `${path}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(staged, snapshot.bytes, { mode: snapshot.mode || 0o600 })
      await renameFileWithWindowsRetryAsync(staged, path)
    } finally {
      await rm(staged, { force: true })
    }
    return true
  } catch {
    return false
  }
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

/** Restore both files from a pre-switch snapshot without relying on incremental sync digests. */
export async function restoreClaudeProfileSettings(
  snapshot: ClaudeProfileSettingsSnapshot | null
): Promise<boolean> {
  if (!snapshot) {
    return true
  }
  return (
    (await restoreFile(snapshot.settingsPath, snapshot.settings)) &&
    (await restoreFile(snapshot.syncPath, snapshot.sync))
  )
}
