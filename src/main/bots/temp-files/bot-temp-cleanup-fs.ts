// Async filesystem inspection, collision-free destination picking, and cross-device safe moves for bot temp clean-up.
import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { cp, lstat, mkdir, readdir, readFile, rename, rm, utimes } from 'node:fs/promises'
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
const MAX_GIT_HEAD_BYTES = 4096
const YIELD_EVERY = 64
const IN_USE_ERRNO_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'])
const BARE_GIT_HEAD_CONTENT = /^(?:ref:\s*\S+|[0-9a-f]{40}|[0-9a-f]{64})$/i

export type BotTempCleanupFsOps = {
  lstat: (path: string) => Promise<Stats>
  readdir: (path: string) => Promise<string[]>
  readFile: (path: string, encoding: 'utf8') => Promise<string>
  mkdir: typeof mkdir
  rename: (oldPath: string, newPath: string) => Promise<void>
  utimes: (path: string, atime: Date, mtime: Date) => Promise<void>
  cp: typeof cp
  rm: typeof rm
}

export const DEFAULT_BOT_TEMP_CLEANUP_FS_OPS: BotTempCleanupFsOps = {
  lstat: (path) => lstat(path),
  readdir: (path) => readdir(path),
  readFile: (path, encoding) => readFile(path, encoding),
  mkdir,
  rename: (oldPath, newPath) => rename(oldPath, newPath),
  utimes: (path, atime, mtime) => utimes(path, atime, mtime),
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

function findEntryName(
  names: readonly string[],
  expected: string,
  platform: NodeJS.Platform
): string | null {
  if (platform !== 'win32') {
    return names.includes(expected) ? expected : null
  }
  const target = expected.toLowerCase()
  return names.find((name) => name.toLowerCase() === target) ?? null
}

async function detectBareGitRepositoryRoot(
  dirPath: string,
  names: readonly string[],
  platform: NodeJS.Platform,
  fsOps: BotTempCleanupFsOps
): Promise<'git_worktree' | 'in_use' | null> {
  const headName = findEntryName(names, 'HEAD', platform)
  const objectsName = findEntryName(names, 'objects', platform)
  const refsName = findEntryName(names, 'refs', platform)
  if (!headName || !objectsName || !refsName) {
    return null
  }
  const headPath = join(dirPath, headName)
  const objectsPath = join(dirPath, objectsName)
  const refsPath = join(dirPath, refsName)
  try {
    const [headStat, objectsStat, refsStat] = await Promise.all([
      fsOps.lstat(headPath),
      fsOps.lstat(objectsPath),
      fsOps.lstat(refsPath)
    ])
    if (
      !headStat.isFile() ||
      headStat.size > MAX_GIT_HEAD_BYTES ||
      !objectsStat.isDirectory() ||
      !refsStat.isDirectory()
    ) {
      return null
    }
    const content = await fsOps.readFile(headPath, 'utf8')
    return BARE_GIT_HEAD_CONTENT.test(content.trim()) ? 'git_worktree' : null
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    if (isInUseError(error)) {
      return 'in_use'
    }
    throw error
  }
}

/** Recursively inspects a directory using lstat only, checking for .git markers, bare repos, symlinks, and newest mtime. */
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
    const bareStatus = await detectBareGitRepositoryRoot(current.path, names, platform, fsOps)
    if (bareStatus !== null) {
      return { status: bareStatus }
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
  moveTimeMs: number,
  fsOps: BotTempCleanupFsOps
): Promise<void> {
  await fsOps.mkdir(tempDir, { recursive: true })
  const moveTime = new Date(moveTimeMs)
  try {
    await fsOps.rename(sourcePath, destinationPath)
    // Start the temp retention window at move time while keeping descendant timestamps intact.
    await fsOps.utimes(destinationPath, moveTime, moveTime)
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
  await fsOps.utimes(destinationPath, moveTime, moveTime)
  // Keep the verified destination intact if recursive source removal partially deletes before throwing.
  await fsOps.rm(sourcePath, { recursive: true, force: true })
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
