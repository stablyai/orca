import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, posix, win32 } from 'node:path'
import { parseWslUncPath, toWindowsWslDrivePath } from '#shared/file-access/wsl-paths'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  readGitAdminFile,
  resolveGitCommonDirectory
} from '#shared/git/metadata/git-common-directory'
import { resolveGitMetadataPath } from '#shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known'

const REALPATH_TIMEOUT_MS = 2_000

/** What a record says when Windows can't tell where its path starts. */
type PartialPlace = { tail: string[]; fromRoot: boolean }

type WorktreeRecordPlaces = { mayName: (path: string) => boolean }

/** The places a repo's worktree records name; null when any record can't be read, so nothing is ruled out. */
export async function readWorktreeRecordPlaces(
  repoPath: string
): Promise<WorktreeRecordPlaces | null> {
  try {
    const commonDir = await resolveGitCommonDirectory(
      repoPath,
      {},
      {
        statPath: (file) => stat(file),
        readPath: (file) => readGitAdminFile(file),
        join,
        resolvePath: (base, pointer) => {
          const path = resolveGitMetadataPath(base, pointer)
          if (path && isWslBackedPath(path)) {
            throw new Error('The Git folder is inside a WSL distro.')
          }
          return path
        },
        parseMarker: parseGitdirMarkerPayload,
        isMissing: isDefinitiveAbsence
      }
    )
    if (!commonDir) {
      return null
    }
    const places = new Set<string>()
    const partial: PartialPlace[] = []
    for (const { entry, path } of await readRecords(await realFolder(commonDir))) {
      const place = placeOfRecord(entry, path)
      if (typeof place === 'string') {
        places.add(place)
      } else {
        partial.push(place)
      }
      // Git for Windows spells it as opened, for example on a substituted drive.
      const asOpened = placeOfRecord(join(commonDir, 'worktrees', basename(entry)), path)
      if (typeof asOpened === 'string') {
        places.add(asOpened)
      }
    }
    return {
      mayName: (path) =>
        places.has(worktreeRecordPlaceKey(path)) || partial.some((p) => mayBePlace(p, path))
    }
  } catch (error) {
    console.warn('[worktrees] Could not read worktree records; keeping unlisted ones:', error)
    return null
  }
}

/** Git counts a relative link's `..` from the real folder, not from a junction to it. */
async function realFolder(path: string): Promise<string> {
  const real = await withTimeoutResult(realpath(path), REALPATH_TIMEOUT_MS)
  if (!real.ok || isWslBackedPath(real.value)) {
    throw new Error(`Could not resolve the Git folder: ${path}`)
  }
  return real.value
}

async function readRecords(commonDir: string): Promise<{ entry: string; path: string }[]> {
  const root = join(commonDir, 'worktrees')
  const entries = await readdir(root, { withFileTypes: true }).catch(async (error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    // Only a listable Git folder makes a missing one a repo without linked worktrees.
    await readdir(dirname(root))
    return []
  })
  return Promise.all(
    entries
      .filter((entry) => !entry.isFile())
      .map(async ({ name }) => {
        const entry = join(root, name)
        const text = await readFile(join(entry, 'gitdir'), 'utf8')
        const path = /^([^\0\r\n]+)[\\/]\.git\s*$/.exec(text)?.[1]
        if (!path) {
          throw new Error(`Damaged worktree record: ${entry}`)
        }
        return { entry, path }
      })
  )
}

function placeOfRecord(entry: string, path: string): string | PartialPlace {
  if (process.platform !== 'win32') {
    return worktreeRecordPlaceKey(posix.resolve(entry, path))
  }
  if (/^(?:[\\/]|[A-Za-z]:)/.test(path)) {
    // WSL can mount a drive anywhere, so another Linux path may still be on one.
    return /^\/(?!\/)/.test(path) && !toWindowsWslDrivePath(path)
      ? { tail: parts(path), fromRoot: true }
      : worktreeRecordPlaceKey(path)
  }
  const steps = parts(path)
  const up = steps.filter((step) => step === '..').length
  // Above the drive's root, the path goes on in the distro, below an unknown mount point.
  return up > parts(entry.slice(win32.parse(entry).root.length)).length
    ? { tail: steps.slice(up), fromRoot: false }
    : worktreeRecordPlaceKey(win32.resolve(entry, path))
}

function mayBePlace({ tail, fromRoot }: PartialPlace, path: string): boolean {
  const linux = linuxPathOf(path)
  if (linux) {
    const place = parts(linux)
    return endsWith(place, tail) && (!fromRoot || place.length === tail.length)
  }
  const place = parts(path.slice(win32.parse(path).root.length).toLowerCase())
  const named = tail.map((step) => step.toLowerCase())
  return endsWith(named, place) || (!fromRoot && endsWith(place, named))
}

function parts(path: string): string[] {
  return path
    .normalize('NFC')
    .split(/[\\/]+/)
    .filter(Boolean)
}

function endsWith(whole: readonly string[], end: readonly string[]): boolean {
  return end.every((step, index) => step === whole[whole.length - end.length + index])
}

function linuxPathOf(path: string): string | null {
  return parseWslUncPath(path)?.linuxPath ?? (/^\/(?!\/)/.test(path) ? path : null)
}

/** One key for each spelling of a place: `/mnt/c/x`, `C:\x`; `/home/x`, `\\wsl.localhost\D\home\x`. */
export function worktreeRecordPlaceKey(path: string): string {
  if (process.platform !== 'win32') {
    return posix
      .normalize(path)
      .replace(/(?<=[^/])\/+$/, '')
      .normalize('NFC')
  }
  const linux = linuxPathOf(path)
  const windows = linux ? toWindowsWslDrivePath(linux) : path
  // A record names no distro, so the same path in two distros counts as one.
  const place = windows ? win32.normalize(windows).toLowerCase() : (linux ?? path)
  return place.replace(/(?<=[^:\\/])[\\/]+$/, '').normalize('NFC')
}
