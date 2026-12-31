import { createHash, randomUUID } from 'node:crypto'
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
import { sameClaudeProfilePath, stripWindowsDevicePrefix } from './claude-profile-folder-paths'
import { isReservedSkillName } from './claude-profile-sharing'

export { canonicalClaudeProfilePath, sameClaudeProfilePath } from './claude-profile-folder-paths'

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

export type ClaudeProfileSourceRecord = {
  configDir: string
  /** SHA-256 digests of regular files copied by Orca from `configDir`. */
  copiedFiles: Record<string, string>
  /** Non-empty while an interrupted or failed switch left links/copies into another folder. */
  pendingSource?: string
  pendingCopiedFiles?: Record<string, string>
}

function readDigestMap(value: unknown): Record<string, string> {
  const result: Record<string, string> = {}
  if (typeof value === 'object' && value !== null) {
    for (const [name, digest] of Object.entries(value)) {
      if (typeof digest === 'string' && digest) {
        result[name] = digest
      }
    }
  }
  return result
}

export async function readClaudeProfileSourceRecord(
  profileHome: string
): Promise<ClaudeProfileSourceRecord | null> {
  const text = await orNullWhenAbsent(() => readFile(sourceRecordPath(profileHome), 'utf8'))
  try {
    const record = text === null ? null : parseJsonWithoutByteOrderMark(text)
    if (typeof record !== 'object' || record === null || !('configDir' in record)) {
      return null
    }
    const dir = record.configDir
    if (typeof dir !== 'string' || !dir) {
      return null
    }
    const copiedFiles = 'copiedFiles' in record ? readDigestMap(record.copiedFiles) : {}
    const pendingSource =
      'pendingSource' in record && typeof record.pendingSource === 'string' && record.pendingSource
        ? record.pendingSource
        : undefined
    const pendingCopiedFiles =
      pendingSource && 'pendingCopiedFiles' in record
        ? readDigestMap(record.pendingCopiedFiles)
        : undefined
    return {
      configDir: dir,
      copiedFiles,
      ...(pendingSource ? { pendingSource } : {}),
      ...(pendingCopiedFiles && Object.keys(pendingCopiedFiles).length > 0
        ? { pendingCopiedFiles }
        : {})
    }
  } catch {
    // An unparsable record is rewritten by the next setup.
    return null
  }
}

export async function readClaudeProfileSource(profileHome: string): Promise<string | null> {
  return (await readClaudeProfileSourceRecord(profileHome))?.configDir ?? null
}

/** Preserve recorded digests for managed copies that still exist in `profileHome` on refresh. */
export async function mergeSurvivingCopiedFiles(
  profileHome: string,
  previous: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>
): Promise<Record<string, string>> {
  const merged: Record<string, string> = { ...current }
  for (const [name, digest] of Object.entries(previous)) {
    if (name in merged) {
      continue
    }
    const entry = await lstatIfPresent(join(profileHome, name)).catch(() => undefined)
    if (entry?.isFile()) {
      merged[name] = digest
    }
  }
  return merged
}

function sameCopiedFiles(left: Record<string, string>, right: Record<string, string>): boolean {
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key])
}

export async function writeClaudeProfileSource(
  profileHome: string,
  source: string,
  platform: NodeJS.Platform = process.platform,
  copiedFiles: Record<string, string> = {},
  pending?: { source: string; copiedFiles?: Record<string, string> }
): Promise<void> {
  const recorded = await readClaudeProfileSourceRecord(profileHome)
  const pendingSource = pending ? resolve(pending.source) : undefined
  const pendingCopiedFiles = pending?.copiedFiles ?? {}
  if (
    recorded !== null &&
    sameClaudeProfilePath(recorded.configDir, source, platform) &&
    sameCopiedFiles(recorded.copiedFiles, copiedFiles) &&
    (recorded.pendingSource === undefined) === (pendingSource === undefined) &&
    (!pendingSource ||
      (sameClaudeProfilePath(recorded.pendingSource!, pendingSource, platform) &&
        sameCopiedFiles(recorded.pendingCopiedFiles ?? {}, pendingCopiedFiles)))
  ) {
    return
  }
  const target = sourceRecordPath(profileHome)
  const staged = `${target}.${process.pid}.${randomUUID()}.tmp`
  const payload = {
    configDir: resolve(source),
    ...(Object.keys(copiedFiles).length > 0 ? { copiedFiles } : {}),
    ...(pendingSource ? { pendingSource } : {}),
    ...(pendingSource && Object.keys(pendingCopiedFiles).length > 0 ? { pendingCopiedFiles } : {})
  }
  try {
    await writeFile(staged, `${JSON.stringify(payload)}\n`, { mode: 0o600 })
    await renameFileWithWindowsRetryAsync(staged, target)
  } finally {
    await rm(staged, { force: true })
  }
}

/** True when `source/settings.json` exists and cannot be read or parsed as a JSON object. */
export async function hasUnreadableClaudeSettings(source: string): Promise<boolean> {
  try {
    const text = await readFile(join(source, 'settings.json'), 'utf8')
    const parsed: unknown = parseJsonWithoutByteOrderMark(text)
    return typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
}

/** A prepared profile without a record shared from `legacySource`, the default before folders were chosen. */
export async function claudeProfileSourceChanged(
  profileHome: string,
  source: string,
  legacySource: string,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const record = await readClaudeProfileSourceRecord(profileHome)
  if (record?.pendingSource) {
    return true
  }
  return !sameClaudeProfilePath(record?.configDir ?? legacySource, source, platform)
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

async function matchesDigest(file: string, expectedDigest: string): Promise<boolean> {
  try {
    const digest = createHash('sha256')
      .update(await readFile(file))
      .digest('hex')
    return digest === expectedDigest
  } catch {
    return false
  }
}

/** True for a copy still as Orca made it: by its recorded digest, or the same as its source. */
export async function isUneditedProfileCopy(
  target: string,
  old: string,
  orcaCopy: Buffer | undefined,
  recordedDigest: string | undefined
): Promise<boolean> {
  return (
    (recordedDigest !== undefined && (await matchesDigest(target, recordedDigest))) ||
    (await sameBytes(target, old)) ||
    (orcaCopy !== undefined && (await sameBytes(target, orcaCopy)))
  )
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
  copiedFileDigests: Readonly<Record<string, string>>,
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
  // Personal skills can be linked one by one inside the account's own skills folder.
  if (name === 'skills' && entry?.isDirectory()) {
    for (const skill of await readdir(target)) {
      if (isReservedSkillName(skill)) {
        continue
      }
      const link = join(target, skill)
      if (
        (await lstatIfPresent(link))?.isSymbolicLink() &&
        (await linksIntoOld(link, join(old, skill), target, platform))
      ) {
        await unlink(link).catch(() => rmdir(link))
      }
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
  // Match provisioning's statSync: a dangling symlink in `next` is absent, so drop the old copy.
  const nextIsFile = await stat(join(next, name)).then(
    (stats) => stats.isFile(),
    (error: unknown) => !isDefinitiveAbsence(error)
  )
  if (
    !nextIsFile &&
    (await isUneditedProfileCopy(target, old, orcaCopies[name], copiedFileDigests[name]))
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
  platform: NodeJS.Platform = process.platform,
  copiedFileDigests: Readonly<Record<string, string>> = {}
): Promise<boolean> {
  const names = (await orNullWhenAbsent(() => readdir(profileHome))) ?? []
  let released = true
  for (const name of names) {
    // Hidden entries hold this account's own state and login, never a shared copy.
    if (name.startsWith('.')) {
      continue
    }
    try {
      await releaseEntry(profileHome, name, previous, next, orcaCopies, copiedFileDigests, platform)
    } catch {
      released = false
    }
  }
  return released
}
