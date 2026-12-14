import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { constants } from 'node:fs'
import { copyFile, mkdir, readlink, realpath, rmdir, stat, symlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  copyFileWithWindowsRetryAsync,
  renameFileWithWindowsRetryAsync
} from '../../../../shared/file-write/windows-retry-file-operations'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import {
  isLinkedDirectory,
  lstatIfPresent,
  removeDirectoryLink
} from '../../../filesystem/merged-directory-link'
import { readEntries } from './codex-account-history-folder-listing'

// Codex's memory pipeline rejects a symlinked root (memories, memories_vN, memories_extensions).
const MEMORY_DIRECTORY = /^memories(?:_v\d+|_extensions)?$/
// Starts with `.orca` so sharing never links the staging folder into the store.
export const MEMORIES_MIGRATION_DIR = '.orca-memories-migration'
const TMP_SUFFIX = '.tmp'
const TMP_STAGE = /^(memories(?:_v\d+|_extensions)?)(?:\.[^.]+)?\.tmp$/
const READY_SUFFIX = '.ready'

export function isMemoryDirectoryName(name: string): boolean {
  return MEMORY_DIRECTORY.test(name)
}

function stripWindowsExtendedPrefix(raw: string): string {
  if (raw.startsWith('\\\\?\\UNC\\')) {
    return `\\\\${raw.slice('\\\\?\\UNC\\'.length)}`
  }
  return raw.startsWith('\\\\?\\') ? raw.slice('\\\\?\\'.length) : raw
}

/** Classifies a memories entry when it is a store-pointing link (`live` or `dangling`), else false. */
async function classifyStoreMemoriesLink(
  link: string,
  storeHome: string,
  name: string
): Promise<'live' | 'dangling' | false> {
  const storeDir = join(storeHome, name)
  if (await isLinkedDirectory(link, storeDir)) {
    return 'live'
  }
  const linkStat = await lstatIfPresent(link)
  if (!linkStat?.isSymbolicLink()) {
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
  const rawTarget = stripWindowsExtendedPrefix(await readlink(link))
  const resolvedTarget = resolve(dirname(link), rawTarget)
  const targetParent = dirname(resolvedTarget)
  const [resolvedTargetParent, storeReal] = await Promise.all([
    realpath(targetParent).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return targetParent
      }
      throw error
    }),
    realpath(storeHome).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return resolve(storeHome)
      }
      throw error
    })
  ])
  const candidate = normalizeRuntimePathForComparison(
    join(resolvedTargetParent, basename(resolvedTarget))
  )
  const expected = new Set([
    normalizeRuntimePathForComparison(join(storeReal, name)),
    normalizeRuntimePathForComparison(join(resolve(storeHome), name))
  ])
  return expected.has(candidate) ? 'dangling' : false
}

/** True when a stale store memories link or incomplete migration stage still needs repair. */
export async function hasPendingMemoriesMigration(
  accountHome: string,
  storeHome: string,
  accountEntries: readonly Dirent[]
): Promise<boolean> {
  const memoryLinks: string[] = []
  for (const entry of accountEntries) {
    if (entry.name === MEMORIES_MIGRATION_DIR) {
      return true
    }
    if (entry.isSymbolicLink() && isMemoryDirectoryName(entry.name)) {
      memoryLinks.push(entry.name)
    }
  }
  if (memoryLinks.length === 0) {
    return false
  }
  const kinds = await Promise.all(
    memoryLinks.map((name) =>
      classifyStoreMemoriesLink(join(accountHome, name), storeHome, name).catch(() => 'error')
    )
  )
  return kinds.some((kind) => kind !== false)
}

async function copyDirectoryTree(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true })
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

function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

async function mergeMissingTree(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true })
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
          await mergeMissingTree(source, destination)
        }
      } else if (existing.isDirectory()) {
        await mergeMissingTree(source, destination)
      }
    } else if (entry.isFile() && !existing) {
      try {
        await copyFile(source, destination, constants.COPYFILE_EXCL)
      } catch (error) {
        if (!isErrorCode(error, 'EEXIST')) {
          throw error
        }
      }
    }
  }
}

async function finishReadySwap(
  readyDir: string,
  link: string,
  restoreTarget: string | null,
  platform: NodeJS.Platform
): Promise<void> {
  try {
    await renameFileWithWindowsRetryAsync(readyDir, link)
  } catch (renameError) {
    const raced = await lstatIfPresent(link)
    if (raced?.isDirectory()) {
      // Another process created a real folder mid-swap: preserve both without clobbering it.
      await mergeMissingTree(readyDir, link)
      await removeTree(readyDir)
      return
    }
    if (!raced && restoreTarget) {
      // Restore the link so notes stay readable until the next pass retries.
      try {
        await symlink(restoreTarget, link, platform === 'win32' ? 'junction' : 'dir')
        await removeTree(readyDir).catch(() => {})
      } catch {
        // Keep readyDir so the next pass finishes moving it into place.
      }
    }
    throw renameError
  }
}

/**
 * Migrates stale memories links created by older builds back into real per-home folders by
 * copying from the store (never modifying or deleting the store's files). Returns false when any
 * link or staging folder could not be resolved so the caller leaves the pass retryable.
 */
export async function migrateStaleMemoriesLinks(args: {
  accountHome: string
  storeHome: string
  platform: NodeJS.Platform
  onWarning: (error: unknown) => void
}): Promise<boolean> {
  const { accountHome, storeHome, platform, onWarning } = args
  const stagingRoot = join(accountHome, MEMORIES_MIGRATION_DIR)
  const accountEntries = await readEntries(accountHome)
  const hasStagingRoot = accountEntries.some((entry) => entry.name === MEMORIES_MIGRATION_DIR)
  const linkNames = new Set(
    accountEntries
      .filter((entry) => entry.isSymbolicLink() && isMemoryDirectoryName(entry.name))
      .map((entry) => entry.name)
  )
  if (!hasStagingRoot && linkNames.size === 0) {
    return true
  }

  let complete = true
  const readyNames = new Set<string>()
  if (hasStagingRoot) {
    const stagingStat = await lstatIfPresent(stagingRoot)
    if (stagingStat && !stagingStat.isDirectory()) {
      onWarning(new Error(`Memories migration staging path is not a directory: ${stagingRoot}`))
      return false
    }
    for (const entry of await readEntries(stagingRoot)) {
      if (!entry.isDirectory()) {
        continue
      }
      if (TMP_STAGE.test(entry.name)) {
        try {
          await removeTree(join(stagingRoot, entry.name))
        } catch (error) {
          complete = false
          onWarning(error)
        }
      } else if (entry.name.endsWith(READY_SUFFIX)) {
        const base = entry.name.slice(0, -READY_SUFFIX.length)
        if (isMemoryDirectoryName(base)) {
          readyNames.add(base)
        }
      }
    }
  }

  const allNames = new Set([...readyNames, ...linkNames])
  for (const name of allNames) {
    const link = join(accountHome, name)
    const tmpDir = join(stagingRoot, `${name}.${randomUUID()}${TMP_SUFFIX}`)
    const readyDir = join(stagingRoot, `${name}${READY_SUFFIX}`)
    try {
      if (readyNames.has(name)) {
        const current = await lstatIfPresent(link)
        if (!current) {
          await finishReadySwap(readyDir, link, null, platform)
          continue
        }
        if (current.isDirectory()) {
          await mergeMissingTree(readyDir, link)
          await removeTree(readyDir)
          continue
        }
        if (current.isSymbolicLink()) {
          const kind = await classifyStoreMemoriesLink(link, storeHome, name)
          if (kind === 'dangling') {
            await removeDirectoryLink(link)
            await finishReadySwap(readyDir, link, null, platform)
            continue
          }
          if (kind === false) {
            await removeTree(readyDir)
            continue
          }
          // Link is still live: discard the older stage and copy fresh below.
          await removeTree(readyDir)
        } else {
          await removeTree(readyDir)
          continue
        }
      }

      const kind = await classifyStoreMemoriesLink(link, storeHome, name)
      if (kind === false) {
        continue
      }
      if (kind === 'dangling') {
        await removeDirectoryLink(link)
        continue
      }

      const target = await realpath(link)
      await mkdir(stagingRoot, { recursive: true })
      await removeTree(tmpDir)
      try {
        await copyDirectoryTree(target, tmpDir)
        await renameFileWithWindowsRetryAsync(tmpDir, readyDir)
      } catch (error) {
        await removeTree(tmpDir).catch(() => {})
        throw error
      }
      await removeDirectoryLink(link)
      await finishReadySwap(readyDir, link, target, platform)
    } catch (error) {
      complete = false
      onWarning(error)
    }
  }

  if ((await lstatIfPresent(stagingRoot))?.isDirectory()) {
    if ((await readEntries(stagingRoot)).length === 0) {
      await rmdir(stagingRoot).catch(() => {})
    } else {
      complete = false
    }
  }

  return complete
}
