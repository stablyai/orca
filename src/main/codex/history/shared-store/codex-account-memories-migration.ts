import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { realpath, rmdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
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
const MEMORIES_MIGRATION_DIR = '.orca-memories-migration'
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

type MemoriesMigration = {
  accountHome: string
  storeHome: string
  platform: NodeJS.Platform
  stagingRoot: string
  onWarning: (error: unknown) => void
  /** Warns and keeps the migration pending, so a later pass retries. */
  keepPending: (error: unknown) => void
}

type LegacyMergeFolder = { entryName: string; targetName: string }

async function findMemoriesWork(accountHome: string): Promise<{
  hasStagingRoot: boolean
  linkNames: Set<string>
  mergeFolders: LegacyMergeFolder[]
}> {
  let hasStagingRoot = false
  const linkNames = new Set<string>()
  const mergeFolders: LegacyMergeFolder[] = []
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
  return { hasStagingRoot, linkNames, mergeFolders }
}

/** Drops unfinished copies and names the finished ones; null when the staging path is no folder. */
async function readStagedMemories({
  stagingRoot,
  onWarning,
  keepPending
}: MemoriesMigration): Promise<Set<string> | null> {
  const readyNames = new Set<string>()
  const stagingStat = await lstatIfPresent(stagingRoot)
  if (stagingStat && !stagingStat.isDirectory()) {
    onWarning(new Error(`Memories migration staging path is not a directory: ${stagingRoot}`))
    return null
  }
  for (const entry of await readEntries(stagingRoot)) {
    if (!entry.isDirectory()) {
      continue
    }
    if (TMP_STAGE.test(entry.name)) {
      await removeTree(join(stagingRoot, entry.name)).catch(keepPending)
    } else if (entry.name.endsWith(READY_SUFFIX)) {
      const base = entry.name.slice(0, -READY_SUFFIX.length)
      if (isMemoryDirectoryName(base)) {
        readyNames.add(base)
      }
    }
  }
  return readyNames
}

async function migrateMemoriesLink(
  { accountHome, storeHome, platform, stagingRoot, keepPending }: MemoriesMigration,
  name: string,
  hasReadyStage: boolean
): Promise<void> {
  const link = join(accountHome, name)
  const tmpDir = join(stagingRoot, `${name}.${randomUUID()}${TMP_SUFFIX}`)
  const readyDir = join(stagingRoot, `${name}${READY_SUFFIX}`)
  try {
    if (hasReadyStage && (await resolveReadyStage(readyDir, link, storeHome, name, platform))) {
      return
    }
    const kind = await classifyStoreMemoriesLink(link, storeHome, name)
    if (kind === false) {
      return
    }
    if (kind === 'dangling') {
      await removeDirectoryLink(link)
      return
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
    keepPending(error)
  }
}

async function recoverLegacyMergeFolder(
  { accountHome, keepPending }: MemoriesMigration,
  { entryName, targetName }: LegacyMergeFolder
): Promise<void> {
  const mergeDir = join(accountHome, entryName)
  const targetDir = join(accountHome, targetName)
  try {
    const targetStat = await lstatIfPresent(targetDir)
    if (!targetStat) {
      await renameFileWithWindowsRetryAsync(mergeDir, targetDir)
    } else if (targetStat.isDirectory()) {
      await mergeMissingTree(mergeDir, targetDir, true)
    } else {
      keepPending(
        new Error(`Cannot recover ${entryName} while ${targetName} is not a real directory`)
      )
    }
  } catch (error) {
    keepPending(error)
  }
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
  const { accountHome, onWarning } = args
  const stagingRoot = join(accountHome, MEMORIES_MIGRATION_DIR)
  const { hasStagingRoot, linkNames, mergeFolders } = await findMemoriesWork(accountHome)
  if (!hasStagingRoot && linkNames.size === 0 && mergeFolders.length === 0) {
    return true
  }
  mergeFolders.sort((left, right) => left.entryName.localeCompare(right.entryName))

  let complete = true
  const keepPending = (error: unknown): void => {
    complete = false
    onWarning(error)
  }
  const migration: MemoriesMigration = { ...args, stagingRoot, keepPending }
  const readyNames = hasStagingRoot ? await readStagedMemories(migration) : new Set<string>()
  if (!readyNames) {
    return false
  }
  for (const name of new Set([...readyNames, ...linkNames])) {
    await migrateMemoriesLink(migration, name, readyNames.has(name))
  }
  for (const mergeFolder of mergeFolders) {
    await recoverLegacyMergeFolder(migration, mergeFolder)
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
