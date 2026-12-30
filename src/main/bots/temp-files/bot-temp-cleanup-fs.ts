// Async filesystem inspection, collision-free destination picking, and cross-device safe moves for bot temp clean-up.
import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { cp, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  normalizeBotHomeEntryKey,
  type BotTempCleanupEntryKind
} from '#shared/bots/temp-files/bot-temp-files'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'

const MAX_INSPECT_DEPTH = 64
const MAX_INSPECT_ENTRIES = 50_000
const YIELD_EVERY = 64
const IN_USE_ERRNO_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'])

export type BotTempCleanupFsOps = {
  lstat: (path: string) => Promise<Stats>
  readdir: (path: string) => Promise<string[]>
  mkdir: typeof mkdir
  rename: (oldPath: string, newPath: string) => Promise<void>
  cp: typeof cp
  rm: typeof rm
}

export const DEFAULT_BOT_TEMP_CLEANUP_FS_OPS: BotTempCleanupFsOps = {
  lstat: (path) => lstat(path),
  readdir: (path) => readdir(path),
  mkdir,
  rename: (oldPath, newPath) => rename(oldPath, newPath),
  cp,
  rm
}

export function isInUseError(error: unknown): boolean {
  return IN_USE_ERRNO_CODES.has(errnoCodeOrUnknown(error))
}

export function isGitMarkerName(name: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? name.toLowerCase() === '.git' : name === '.git'
}

export function entryKindOf(st: Stats): BotTempCleanupEntryKind {
  if (st.isSymbolicLink()) {
    return 'symlink'
  }
  if (st.isDirectory()) {
    return 'directory'
  }
  if (st.isFile()) {
    return 'file'
  }
  return 'other'
}

export function assertDisjointDirectories(
  homeDir: string,
  tempDir: string,
  platform: NodeJS.Platform
): void {
  const norm = (dir: string): string => {
    const normalized = normalizeRuntimePathForComparison(resolve(dir))
    return platform === 'win32' ? normalized.toLowerCase() : normalized
  }
  const home = norm(homeDir)
  const temp = norm(tempDir)
  if (home === temp || temp.startsWith(`${home}/`) || home.startsWith(`${temp}/`)) {
    throw new Error('Bot temporary folder must be outside the bot home folder.')
  }
}

type DirectoryInspection =
  | { status: 'ok'; maxMtimeMs: number; sizeBytes: number }
  | { status: 'git_worktree' | 'symlink' | 'in_use' }

/** Recursively inspects a directory using lstat only, checking for nested .git markers, symlinks, and newest mtime. */
export async function inspectDirectoryTree(
  dirPath: string,
  rootMtimeMs: number,
  platform: NodeJS.Platform,
  fsOps: BotTempCleanupFsOps
): Promise<DirectoryInspection> {
  let maxMtimeMs = rootMtimeMs
  let sizeBytes = 0
  let visited = 0
  const stack: { path: string; depth: number }[] = [{ path: dirPath, depth: 0 }]

  while (stack.length > 0) {
    const current = stack.pop()!
    if (current.depth > MAX_INSPECT_DEPTH) {
      return { status: 'in_use' }
    }
    let names: string[]
    try {
      names = await fsOps.readdir(current.path)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        continue
      }
      if (isInUseError(error)) {
        return { status: 'in_use' }
      }
      throw error
    }
    for (const name of names) {
      visited += 1
      if (visited > MAX_INSPECT_ENTRIES) {
        return { status: 'in_use' }
      }
      if (visited % YIELD_EVERY === 0) {
        await yieldToEventLoop()
      }
      if (isGitMarkerName(name, platform)) {
        return { status: 'git_worktree' }
      }
      const childPath = join(current.path, name)
      let childStat: Stats
      try {
        childStat = await fsOps.lstat(childPath)
      } catch (error) {
        if (isDefinitiveAbsence(error)) {
          continue
        }
        if (isInUseError(error)) {
          return { status: 'in_use' }
        }
        throw error
      }
      if (childStat.isSymbolicLink()) {
        return { status: 'symlink' }
      }
      if (childStat.mtimeMs > maxMtimeMs) {
        maxMtimeMs = childStat.mtimeMs
      }
      if (childStat.isDirectory()) {
        stack.push({ path: childPath, depth: current.depth + 1 })
      } else {
        sizeBytes += childStat.size
      }
    }
  }
  return { status: 'ok', maxMtimeMs, sizeBytes }
}

export async function pathExists(targetPath: string, fsOps: BotTempCleanupFsOps): Promise<boolean> {
  try {
    await fsOps.lstat(targetPath)
    return true
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

function splitEntryName(entryName: string, isDirectory: boolean): { stem: string; ext: string } {
  if (isDirectory) {
    return { stem: entryName, ext: '' }
  }
  const dot = entryName.lastIndexOf('.')
  if (dot <= 0) {
    return { stem: entryName, ext: '' }
  }
  return { stem: entryName.slice(0, dot), ext: entryName.slice(dot) }
}

export async function pickUniqueDestination(
  tempDir: string,
  entryName: string,
  isDirectory: boolean,
  reservedKeys: Set<string>,
  platform: NodeJS.Platform,
  fsOps: BotTempCleanupFsOps
): Promise<string> {
  const { stem, ext } = splitEntryName(entryName, isDirectory)
  for (let suffix = 1; ; suffix += 1) {
    const candidateName = suffix === 1 ? entryName : `${stem}-${suffix}${ext}`
    const key = normalizeBotHomeEntryKey(candidateName, platform)
    if (reservedKeys.has(key)) {
      continue
    }
    const candidatePath = join(tempDir, candidateName)
    if (await pathExists(candidatePath, fsOps)) {
      continue
    }
    reservedKeys.add(key)
    return candidatePath
  }
}

export async function moveEntrySafely(
  sourcePath: string,
  destinationPath: string,
  kind: BotTempCleanupEntryKind,
  sourceSizeBytes: number,
  tempDir: string,
  fsOps: BotTempCleanupFsOps
): Promise<void> {
  await fsOps.mkdir(tempDir, { recursive: true })
  try {
    await fsOps.rename(sourcePath, destinationPath)
    return
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'EXDEV') {
      throw error
    }
  }
  const stagingPath = join(tempDir, `.orca-move-${randomUUID()}`)
  try {
    await fsOps.cp(sourcePath, stagingPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
      verbatimSymlinks: true
    })
    const stagedStat = await fsOps.lstat(stagingPath)
    if (kind === 'file' && stagedStat.size !== sourceSizeBytes) {
      throw new Error('Cross-device copy size verification failed')
    }
    await fsOps.rename(stagingPath, destinationPath)
  } catch (error) {
    await fsOps.rm(stagingPath, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  try {
    await fsOps.rm(sourcePath, { recursive: true, force: true })
  } catch (error) {
    // Source could not be removed (e.g., locked/in use); roll back destination so nothing is duplicated.
    await fsOps.rm(destinationPath, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

export async function readDirectoryNamesSafe(
  dirPath: string,
  fsOps: BotTempCleanupFsOps
): Promise<string[] | null> {
  try {
    return (await fsOps.readdir(dirPath)).toSorted()
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}
