import { randomUUID } from 'node:crypto'
import {
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { basename, dirname, join, posix, resolve, win32 } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'

const HISTORY = 'history.jsonl'
const HISTORY_LINK_SUFFIX = '.orca-profile-link'

/** The folder a profile last shared from; beside settings-sync.json, outside the folder Claude reads. */
function sourceRecordPath(profileHome: string): string {
  return join(dirname(profileHome), 'config-source.json')
}

async function orNullWhenAbsent<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export async function readClaudeProfileSource(profileHome: string): Promise<string | null> {
  const text = await orNullWhenAbsent(() => readFile(sourceRecordPath(profileHome), 'utf8'))
  try {
    const record = text === null ? null : parseJsonWithoutByteOrderMark(text)
    const dir =
      typeof record === 'object' && record !== null && 'configDir' in record
        ? record.configDir
        : undefined
    return typeof dir === 'string' && dir ? dir : null
  } catch {
    // An unparsable record is rewritten by the next setup.
    return null
  }
}

export async function writeClaudeProfileSource(
  profileHome: string,
  source: string,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  const recorded = await readClaudeProfileSource(profileHome)
  if (recorded !== null && sameClaudeProfilePath(recorded, source, platform)) {
    return
  }
  const target = sourceRecordPath(profileHome)
  const staged = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(staged, `${JSON.stringify({ configDir: resolve(source) })}\n`, { mode: 0o600 })
    await renameFileWithWindowsRetryAsync(staged, target)
  } finally {
    await rm(staged, { force: true })
  }
}

/** A prepared profile without a record shared from `legacySource`, the default before folders were chosen. */
export async function claudeProfileSourceChanged(
  profileHome: string,
  source: string,
  legacySource: string,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  return !sameClaudeProfilePath(
    (await readClaudeProfileSource(profileHome)) ?? legacySource,
    source,
    platform
  )
}

function stripWindowsDevicePrefix(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
}

/** Windows paths compare without case and without the `\\?\` prefix junctions can report. */
export function sameClaudeProfilePath(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const pathApi = platform === 'win32' ? win32 : posix
  const normal = (path: string): string => {
    const resolved = pathApi.resolve(platform === 'win32' ? stripWindowsDevicePrefix(path) : path)
    return platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  return normal(left) === normal(right)
}

// Any failure to read means "not proven the same", never an error that stops the release.
async function sameBytes(left: string, right: string | Buffer): Promise<boolean> {
  try {
    const other = typeof right === 'string' ? await readFile(right) : right
    return (await readFile(left)).equals(other)
  } catch {
    return false
  }
}

async function realpathOrNull(path: string): Promise<string | null> {
  return realpath(path).catch(() => null)
}

async function linksIntoOld(
  target: string,
  old: string,
  profileHome: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  // Setup links the source path itself, so the link text names the old folder even when it is
  // deleted or unreadable.
  const raw = await readlink(target)
  const linkPath = platform === 'win32' ? stripWindowsDevicePrefix(raw) : raw
  const pathApi = platform === 'win32' ? win32 : posix
  if (sameClaudeProfilePath(pathApi.resolve(profileHome, linkPath), old, platform)) {
    return true
  }
  const linked = await realpathOrNull(target)
  const oldReal = linked === null ? null : await realpathOrNull(old)
  return linked !== null && oldReal !== null && sameClaudeProfilePath(linked, oldReal, platform)
}

function identity(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}`
}

/** Windows shares prompt history as a hardlink, recorded beside it; it must not outlive its folder. */
async function hardlinkedIntoOld(
  target: string,
  entry: BigIntStats,
  old: string
): Promise<boolean> {
  if (basename(target) !== HISTORY) {
    return false
  }
  const record = await readFile(`${target}${HISTORY_LINK_SUFFIX}`, 'utf8').catch(() => '')
  const previous = await stat(old, { bigint: true }).catch(() => undefined)
  const mine = identity(entry)
  return record.trim() === mine || (previous !== undefined && identity(previous) === mine)
}

async function releaseEntry(
  profileHome: string,
  name: string,
  previous: string,
  next: string,
  orcaCopies: Partial<Record<string, Buffer>>,
  platform: NodeJS.Platform
): Promise<void> {
  const target = join(profileHome, name)
  const entry = await lstatIfPresent(target)
  const old = join(previous, name)
  if (entry?.isSymbolicLink()) {
    if (await linksIntoOld(target, old, profileHome, platform)) {
      // A Windows junction is removed as a directory.
      await unlink(target).catch(() => rmdir(target))
    }
    return
  }
  if (!entry?.isFile() || name === 'settings.json') {
    return
  }
  if (await hardlinkedIntoOld(target, entry, old)) {
    await unlink(target)
    await rm(`${target}${HISTORY_LINK_SUFFIX}`, { force: true })
    return
  }
  const copy = orcaCopies[name]
  if (
    !(await lstatIfPresent(join(next, name)).catch(() => undefined)) &&
    ((await sameBytes(target, old)) || (copy !== undefined && (await sameBytes(target, copy))))
  ) {
    await unlink(target)
  }
}

/**
 * Drop what setup shared from `previous` so the next pass shares from `next`: links into it, and
 * copies the next folder lacks. Moves no files; history made through the old links stays there.
 * False when an entry could not be released, so the caller retries before recording `next`.
 */
export async function releaseClaudeProfileSource(
  profileHome: string,
  previous: string,
  next: string,
  orcaCopies: Partial<Record<string, Buffer>> = {},
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const names = (await orNullWhenAbsent(() => readdir(profileHome))) ?? []
  let released = true
  for (const name of names) {
    // Hidden entries hold this account's own state and login, never a shared copy.
    if (name.startsWith('.')) {
      continue
    }
    try {
      await releaseEntry(profileHome, name, previous, next, orcaCopies, platform)
    } catch {
      released = false
    }
  }
  return released
}
