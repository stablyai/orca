import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { realpath, rmdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import {
  MERGE_PENDING_SUFFIX,
  lstatIfPresent,
  removeDirectoryLink
} from '../../../filesystem/merged-directory-link'
import { readEntries } from './codex-account-history-folder-listing'
import {
  classifyStoreMemoriesLink,
  copyDirectoryTree,
  mergeMissingTree
} from './codex-account-memories-tree'
import { ensureDirectory } from '../../../filesystem/ensure-directory'

// Codex's memory pipeline rejects a symlinked root (memories, memories_vN, memories_extensions).
const MEMORY_DIRECTORY = /^memories(?:_v\d+|_extensions)?$/
// Starts with `.orca` so sharing never links the staging folder into the store.
export const MEMORIES_MIGRATION_DIR = '.orca-memories-migration'
const TMP_SUFFIX = '.tmp'
const TMP_STAGE = /^(memories(?:_v\d+|_extensions)?)(?:\.[^.]+)?\.tmp$/
const READY_SUFFIX = '.ready'
const LEGACY_MEMORY_MERGE_DIR = new RegExp(
  `^(memories(?:_v\\d+|_extensions)?)(?:\\.\\d+)?${MERGE_PENDING_SUFFIX.replaceAll('.', '\\.')}$`
)

export function isMemoryDirectoryName(name: string): boolean {
  return MEMORY_DIRECTORY.test(name)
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

/** Resolves a leftover `.ready` stage; returns true when done, false to copy fresh from a live link. */
async function resolveReadyStage(
  readyDir: string,
  link: string,
  storeHome: string,
  name: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  const current = await lstatIfPresent(link)
  if (!current) {
    await finishReadySwap(readyDir, link, null, platform)
    return true
  }
  if (current.isDirectory()) {
    await mergeMissingTree(readyDir, link)
    await removeTree(readyDir)
    return true
  }
  if (current.isSymbolicLink()) {
    const kind = await classifyStoreMemoriesLink(link, storeHome, name)
    if (kind === 'dangling') {
      await removeDirectoryLink(link)
      await finishReadySwap(readyDir, link, null, platform)
      return true
    }
    await removeTree(readyDir)
    return kind === false
  }
  await removeTree(readyDir)
  return true
}

/**
 * Migrates stale memories links created by older builds back into real per-home folders by
 * copying from the store (never modifying or deleting the store's files) and recovers unique
 * notes from legacy `memories*.orca-profile-merge` folders. Returns false when retryable work stays.
 */
export async function migrateStaleMemoriesLinks(args: {
  accountHome: string
  storeHome: string
  platform: NodeJS.Platform
  onWarning: (error: unknown) => void
}): Promise<boolean> {
  const { accountHome, storeHome, platform, onWarning } = args
  const stagingRoot = join(accountHome, MEMORIES_MIGRATION_DIR)
  let hasStagingRoot = false
  const linkNames = new Set<string>()
  const mergeFolders: { entryName: string; targetName: string }[] = []
  for (const entry of await readEntries(accountHome)) {
    if (entry.name === MEMORIES_MIGRATION_DIR) {
      hasStagingRoot = true
    } else if (entry.isSymbolicLink() && isMemoryDirectoryName(entry.name)) {
      linkNames.add(entry.name)
    } else if (entry.isDirectory()) {
      const match = LEGACY_MEMORY_MERGE_DIR.exec(entry.name)
      if (match) {
        mergeFolders.push({ entryName: entry.name, targetName: match[1] })
      }
    }
  }
  if (!hasStagingRoot && linkNames.size === 0 && mergeFolders.length === 0) {
    return true
  }
  mergeFolders.sort((left, right) => left.entryName.localeCompare(right.entryName))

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
        await removeTree(join(stagingRoot, entry.name)).catch((error) => {
          complete = false
          onWarning(error)
        })
      } else if (entry.name.endsWith(READY_SUFFIX)) {
        const base = entry.name.slice(0, -READY_SUFFIX.length)
        if (isMemoryDirectoryName(base)) {
          readyNames.add(base)
        }
      }
    }
  }

  for (const name of new Set([...readyNames, ...linkNames])) {
    const link = join(accountHome, name)
    const tmpDir = join(stagingRoot, `${name}.${randomUUID()}${TMP_SUFFIX}`)
    const readyDir = join(stagingRoot, `${name}${READY_SUFFIX}`)
    try {
      if (
        readyNames.has(name) &&
        (await resolveReadyStage(readyDir, link, storeHome, name, platform))
      ) {
        continue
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
      await ensureDirectory(stagingRoot)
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

  for (const { entryName, targetName } of mergeFolders) {
    const mergeDir = join(accountHome, entryName)
    const targetDir = join(accountHome, targetName)
    try {
      const targetStat = await lstatIfPresent(targetDir)
      if (!targetStat) {
        await renameFileWithWindowsRetryAsync(mergeDir, targetDir)
      } else if (targetStat.isDirectory()) {
        await mergeMissingTree(mergeDir, targetDir, true)
      } else {
        complete = false
        onWarning(
          new Error(`Cannot recover ${entryName} while ${targetName} is not a real directory`)
        )
      }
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
