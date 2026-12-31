import { randomUUID } from 'node:crypto'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { isPlainRecord } from '#shared/validation/plain-record'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, parse } from 'node:path'
import type {
  BrowserImportFolderChoice,
  BrowserImportFolderProfile
} from '#shared/browser/import/browser-data-import-types'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isFileMissing } from '#shared/errors/errno-code'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  isSafeBrowserProfileDirectory,
  parseChromiumProfileMetadata
} from '../cookies/sources/browser-cookie-source-profiles'
import {
  historyFileSettleCutoff,
  historyFileSignature,
  type BrowserHistorySource
} from '../../foreign-sqlite-readers/browser-history-source'
import { readProfileJson } from './browser-profile-json'

const MAX_DIRECTORY_ENTRIES = 512
const MAX_PROFILES = 64
const MAX_HISTORY_BYTES = 1024n * 1024n * 1024n
const HISTORY_FILES = {
  chromium: 'History',
  firefox: 'places.sqlite',
  safari: 'History.db'
} as const

export type FolderCandidate = Omit<BrowserImportFolderProfile, 'id' | 'directoryLabel'> & {
  directory: string
  dev: bigint
  ino: bigint
}

function displayName(value: string): string {
  return sliceAtCodeUnitLimit(value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim(), 100)
}

export function pastedProfilePath(input: string): string | null {
  const path = input.trim().replace(/^(["'])(.+)\1$/, '$2')
  if (!path || path.length > 32767 || /[\p{Cc}]/u.test(path) || /^[\\/]{2}/.test(path)) {
    return null
  }
  const absolute = /^~[\\/]/.test(path) ? join(homedir(), path.slice(2)) : path
  if (!isAbsolute(absolute) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(absolute))) {
    return null
  }
  const directory = normalize(absolute)
  return directory === parse(directory).root ? null : directory
}

export function folderBrowserLabel(path: string, first: FolderCandidate): string {
  const profile = first.directory
  const individual = basename(path) === basename(profile) && first.format !== 'safari'
  let root = individual ? dirname(profile) : path
  if (/^Profiles$/i.test(basename(root)) && first.format === 'firefox') {
    root = dirname(root)
  } else if (/^User Data$/i.test(basename(root)) && first.format === 'chromium') {
    root = dirname(root)
  }
  return displayName(basename(root)) || displayName(basename(path)) || '…'
}

async function regularFile(path: string, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted()
  try {
    return (await lstat(path)).isFile()
  } catch (error) {
    if (isFileMissing(error)) {
      return false
    }
    throw error
  }
}

async function candidate(directory: string, signal?: AbortSignal): Promise<FolderCandidate | null> {
  signal?.throwIfAborted()
  const info = await lstat(directory, { bigint: true })
  if (!info.isDirectory()) {
    return null
  }
  const name = displayName(basename(directory)) || '…'
  const { dev, ino } = info
  for (const format of ['chromium', 'firefox', 'safari'] as const) {
    if (await regularFile(join(directory, HISTORY_FILES[format]), signal)) {
      return { directory, name, format, dev, ino }
    }
  }
  if (
    (await regularFile(join(directory, 'Preferences'), signal)) ||
    (await regularFile(join(directory, 'Secure Preferences'), signal))
  ) {
    return { directory, name, format: 'chromium', dev, ino }
  }
  return null
}

// Only enumerate actual children. Neither Local State nor profiles.ini can grant access to a path.
export async function discoverImportFolder(
  path: string,
  signal?: AbortSignal
): Promise<FolderCandidate[] | Exclude<BrowserImportFolderChoice, { status: 'selected' }>> {
  signal?.throwIfAborted()
  const root = await realpath(path)
  const direct = await candidate(root, signal)
  if (direct && !(await regularFile(join(root, 'Local State'), signal))) {
    signal?.throwIfAborted()
    if (direct.format === 'chromium') {
      const preferences = await readProfileJson(join(root, 'Preferences'), 4 * 1024 * 1024)
      const profile = isPlainRecord(preferences) ? preferences.profile : null
      if (isPlainRecord(profile) && typeof profile.name === 'string') {
        direct.name = displayName(profile.name) || direct.name
      }
    }
    return [direct]
  }

  const firefoxProfiles = join(root, 'Profiles')
  const container =
    (await regularFile(join(root, 'profiles.ini'), signal)) &&
    (await lstat(firefoxProfiles).catch(() => null))?.isDirectory()
      ? firefoxProfiles
      : root
  const directories: string[] = []
  let entries = 0
  signal?.throwIfAborted()
  for await (const entry of await opendir(container)) {
    signal?.throwIfAborted()
    if (++entries > MAX_DIRECTORY_ENTRIES) {
      return { status: 'too-many' }
    }
    if (
      entry.isDirectory() &&
      entry.name !== 'System Profile' &&
      entry.name !== 'Guest Profile' &&
      isSafeBrowserProfileDirectory(entry.name)
    ) {
      directories.push(entry.name)
    }
  }

  const profiles = await mapWithConcurrency(directories, 4, async (dir) => {
    const profile = await candidate(join(container, dir), signal).catch(() => null)
    signal?.throwIfAborted()
    return profile
  })
  const found = profiles.filter((profile) => profile !== null)
  if (found.length > MAX_PROFILES) {
    return { status: 'too-many' }
  }
  if (found.length === 0) {
    return direct ? [direct] : { status: 'unrecognized' }
  }

  const state = await readProfileJson(join(root, 'Local State'), 4 * 1024 * 1024)
  signal?.throwIfAborted()
  const metadata = parseChromiumProfileMetadata(state)
  const names = new Map(metadata.profiles.map((profile) => [profile.directory, profile.name]))
  for (const profile of found) {
    const name = displayName(names.get(basename(profile.directory)) ?? '')
    if (profile.format === 'chromium' && name && name !== profile.name) {
      profile.name = name
    }
  }
  const preferred = metadata.preferredDirectories[0] ?? 'Default'
  const collator = new Intl.Collator(undefined, { numeric: true })
  return found.sort(
    (a, b) =>
      Number(basename(b.directory) === preferred) - Number(basename(a.directory) === preferred) ||
      collator.compare(a.name, b.name)
  )
}

export async function isCurrentFolderProfile(profile: FolderCandidate): Promise<boolean> {
  const { directory, dev, ino } = profile
  const info = await lstat(directory, { bigint: true })
  return (
    info.isDirectory() &&
    info.dev === dev &&
    info.ino === ino &&
    (await realpath(directory)) === directory
  )
}

type FolderHistorySource = {
  path: string
  dev: bigint
  ino: bigint
  identity: BrowserHistorySource
}

export async function folderHistorySource(
  profile: FolderCandidate
): Promise<FolderHistorySource | { issue: 'history-too-large' | 'unreadable' } | null> {
  const file = join(profile.directory, HISTORY_FILES[profile.format])
  const settledBefore = historyFileSettleCutoff()
  // Limit snapshot disk use and reject links on the database and its sidecars.
  let bytes = 0n
  let database: FolderHistorySource | null = null
  for (const suffix of ['', '-wal', '-journal', '-shm']) {
    const info = await lstat(file + suffix, { bigint: true }).catch((error: unknown) => {
      if (!isFileMissing(error)) {
        throw error
      }
      return null
    })
    if (!info) {
      if (!suffix) {
        return null
      }
      continue
    }
    bytes += info.size
    if (!info.isFile()) {
      return { issue: 'unreadable' }
    }
    if (!suffix) {
      database = {
        path: file,
        dev: info.dev,
        ino: info.ino,
        identity: {
          database: historyFileSignature(info),
          wal: null,
          journal: null
        }
      }
    } else if (database && suffix === '-wal') {
      database.identity.wal = historyFileSignature(info)
    } else if (database && suffix === '-journal') {
      database.identity.journal = historyFileSignature(info)
    }
    if (
      database &&
      suffix !== '-shm' &&
      (!info.ino || info.ctimeMs >= settledBefore || info.mtimeMs >= settledBefore)
    ) {
      database.identity.nonce ??= randomUUID()
    }
    if (bytes > MAX_HISTORY_BYTES) {
      return { issue: 'history-too-large' }
    }
  }
  return database
}
