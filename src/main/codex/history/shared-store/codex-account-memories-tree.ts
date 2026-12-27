import { constants } from 'node:fs'
import { copyFile, link, readlink, realpath, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  copyFileWithWindowsRetryAsync,
  renameFileWithWindowsRetryAsync
} from '../../../../shared/file-write/windows-retry-file-operations'
import { isLinkedDirectory, lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { readEntries } from './codex-account-history-folder-listing'
import { ensureDirectory } from '../../../filesystem/ensure-directory'

function stripWindowsExtendedPrefix(raw: string): string {
  if (raw.startsWith('\\\\?\\UNC\\')) {
    return `\\\\${raw.slice('\\\\?\\UNC\\'.length)}`
  }
  return raw.startsWith('\\\\?\\') ? raw.slice('\\\\?\\'.length) : raw
}

function realpathOr(path: string, fallback: string): Promise<string> {
  return realpath(path).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return fallback
    }
    throw error
  })
}

const HARD_LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'EXDEV'])

function errorCode(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : ''
}

function isErrorCode(error: unknown, code: string): boolean {
  return errorCode(error) === code
}

/** Whether the link's own text names the store's folder, read without going through the link. */
export async function namesStoreFolder(
  link: string,
  storeHome: string,
  name: string
): Promise<boolean> {
  const resolvedTarget = resolve(dirname(link), stripWindowsExtendedPrefix(await readlink(link)))
  const targetParent = dirname(resolvedTarget)
  const [resolvedTargetParent, storeReal] = await Promise.all([
    realpathOr(targetParent, targetParent),
    realpathOr(storeHome, resolve(storeHome))
  ])
  const candidate = normalizeRuntimePathForComparison(
    join(resolvedTargetParent, basename(resolvedTarget))
  )
  const expected = new Set([
    normalizeRuntimePathForComparison(join(storeReal, name)),
    normalizeRuntimePathForComparison(join(resolve(storeHome), name))
  ])
  return expected.has(candidate)
}

/** Classifies a memories entry when it is a store-pointing link (`live` or `dangling`), else false. */
export async function classifyStoreMemoriesLink(
  link: string,
  storeHome: string,
  name: string
): Promise<'live' | 'dangling' | false> {
  if (await isLinkedDirectory(link, join(storeHome, name))) {
    return 'live'
  }
  if (!(await lstatIfPresent(link))?.isSymbolicLink()) {
    return false
  }
  try {
    // Live link to another target (such as a user-created symlink): leave it untouched.
    await stat(link)
    return false
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  return (await namesStoreFolder(link, storeHome, name)) ? 'dangling' : false
}

export async function copyDirectoryTree(from: string, to: string): Promise<void> {
  await ensureDirectory(to)
  for (const entry of await readEntries(from)) {
    const source = join(from, entry.name)
    const destination = join(to, entry.name)
    if (entry.isDirectory()) {
      await copyDirectoryTree(source, destination)
    } else if (entry.isFile()) {
      await copyFileWithWindowsRetryAsync(source, destination)
    }
  }
}

export async function mergeMissingTree(
  from: string,
  to: string,
  removeMoved = false
): Promise<void> {
  await ensureDirectory(to)
  for (const entry of await readEntries(from)) {
    const source = join(from, entry.name)
    const destination = join(to, entry.name)
    const existing = await lstatIfPresent(destination)
    if (entry.isDirectory()) {
      if (!existing) {
        try {
          await renameFileWithWindowsRetryAsync(source, destination)
        } catch (error) {
          if (!(await lstatIfPresent(destination))?.isDirectory()) {
            throw error
          }
          await mergeMissingTree(source, destination, removeMoved)
        }
      } else if (existing.isDirectory()) {
        await mergeMissingTree(source, destination, removeMoved)
      }
    } else if (entry.isFile() && !existing) {
      try {
        // Hard-linking publishes the file atomically and fails with EEXIST on a racing writer.
        await link(source, destination)
      } catch (error) {
        if (isErrorCode(error, 'EEXIST')) {
          continue
        }
        if (!HARD_LINK_UNSUPPORTED.has(errorCode(error))) {
          throw error
        }
        try {
          await copyFile(source, destination, constants.COPYFILE_EXCL)
        } catch (copyError) {
          if (isErrorCode(copyError, 'EEXIST')) {
            continue
          }
          throw copyError
        }
      }
      if (removeMoved) {
        await unlink(source)
      }
    } else if (removeMoved && entry.isFile() && existing?.isFile()) {
      const sourceStat = await lstatIfPresent(source)
      if (
        sourceStat?.isFile() &&
        sourceStat.dev === existing.dev &&
        sourceStat.ino === existing.ino &&
        sourceStat.ino !== 0n
      ) {
        // Previous pass linked this file and stopped before unlinking the legacy name.
        await unlink(source)
      }
    }
  }
  if (removeMoved && (await readEntries(from)).length === 0) {
    await rmdir(from)
  }
}
