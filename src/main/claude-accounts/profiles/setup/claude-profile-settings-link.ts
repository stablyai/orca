import { randomUUID } from 'node:crypto'
import {
  chmod,
  link,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'

const PRE_LINK_BACKUP_FILENAME = 'settings-before-link.json'

function isErrnoCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

async function lstatIfPresentAsync(
  file: string
): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(file)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

async function isReadableJsonObject(file: string): Promise<boolean> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
}

async function publishWithoutOverwrite(staged: string, target: string): Promise<boolean> {
  try {
    await link(staged, target)
    return true
  } catch (error) {
    if (isErrnoCode(error, 'EEXIST')) {
      return false
    }
    throw error
  }
}

async function replaceDanglingSymlinkAtomically(source: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  const tmpLink = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    // Link the source path so later user symlink changes are followed.
    await symlink(source, tmpLink, 'file')
    await rename(tmpLink, target)
  } finally {
    await rm(tmpLink, { force: true })
  }
}

async function createSettingsSymlink(source: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  try {
    await symlink(source, target, 'file')
  } catch (error) {
    if (isErrnoCode(error, 'EEXIST')) {
      throw new ClaudeProfileSurfaceError('locked', 'Profile Claude settings changed during link')
    }
    throw error
  }
}

async function nextPreLinkBackupPath(record: string): Promise<string> {
  const dir = dirname(record)
  const primary = join(dir, PRE_LINK_BACKUP_FILENAME)
  return (await lstatIfPresentAsync(primary))
    ? join(dir, `settings-before-link-${randomUUID().slice(0, 8)}.json`)
    : primary
}

async function migrateSettingsCopyToLink(
  source: string,
  target: string,
  record: string
): Promise<ClaudeProfileSurfaceOutcome> {
  try {
    await readFile(target)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw new ClaudeProfileSurfaceError('unreadable', 'Profile Claude settings are unreadable')
    }
    await createSettingsSymlink(source, target)
    await rm(record, { force: true })
    return 'linked'
  }
  const backupPath = await nextPreLinkBackupPath(record)
  await mkdir(dirname(backupPath), { recursive: true })
  // Move target itself to backupPath so it keeps the original inode (captures open-fd writes, zero ENOSPC).
  await rename(target, backupPath)
  try {
    await chmod(backupPath, 0o600)
    await createSettingsSymlink(source, target)
    await rm(record, { force: true })
    return 'linked'
  } catch (error) {
    try {
      if (await publishWithoutOverwrite(backupPath, target)) {
        // Drop the backup link once restored so target and backupPath never share hard-linked names.
        await rm(backupPath, { force: true })
      }
    } catch {
      // Keep backupPath intact on disk if restore fails.
    }
    throw error
  }
}

export async function isClaudeProfileSettingsLinkedTo(
  source: string,
  target: string
): Promise<boolean> {
  if (!(await lstatIfPresentAsync(target))?.isSymbolicLink()) {
    return false
  }
  try {
    return (await realpath(target)) === (await realpath(source))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return false
    }
    try {
      return resolve(dirname(target), await readlink(target)) === resolve(source)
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
export async function linkClaudeProfileSettings(
  source: string,
  target: string,
  record: string
): Promise<ClaudeProfileSurfaceOutcome> {
  let canonicalSource: string
  try {
    canonicalSource = await realpath(source)
    if (!(await stat(canonicalSource)).isFile()) {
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

  const entry = await lstatIfPresentAsync(target)
  if (entry?.isSymbolicLink()) {
    try {
      if ((await realpath(target)) === canonicalSource) {
        await rm(record, { force: true })
        return 'unchanged'
      }
      return 'user-owned'
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      await replaceDanglingSymlinkAtomically(source, target)
      await rm(record, { force: true })
      return 'linked'
    }
  }

  if (entry) {
    if (!entry.isFile()) {
      return 'user-owned'
    }
    if (!(await isReadableJsonObject(source))) {
      throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
    }
    return await migrateSettingsCopyToLink(source, target, record)
  }

  await createSettingsSymlink(source, target)
  await rm(record, { force: true })
  return 'linked'
}
