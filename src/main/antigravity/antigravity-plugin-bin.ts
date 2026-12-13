// Pre-seeds Antigravity CLI plugin binaries into per-chat session slots with zero-copy links
// or copy-on-write clones so new slots do not re-download ~178 MB of plugin binaries.

import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { linkFileWithoutOverwrite } from './native-file-credential-archive'

const PLUGIN_BIN_DIR = 'plugin_bin'
const MAX_WALK_DEPTH = 4
const CLONE_FALLBACK = ['EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS', 'EINVAL', 'EACCES'] as const
const LINK_FALLBACK = ['EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS', 'EACCES'] as const

const hasCode = (error: unknown, ...codes: readonly string[]): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  codes.includes(String(error.code))

const lstatSafe = (path: string) =>
  fs
    .lstat(path)
    .catch((error: unknown) => (hasCode(error, 'ENOENT', 'ENOTDIR') ? null : Promise.reject(error)))

const statSafe = (path: string) =>
  fs
    .stat(path)
    .catch((error: unknown) => (hasCode(error, 'ENOENT', 'ENOTDIR') ? null : Promise.reject(error)))

function isTransientEntry(name: string): boolean {
  return name.includes('.download-') || name.endsWith('.tmp')
}

function normalizePathKey(value: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? value.toLowerCase() : value
}

function resolvePluginBinSources(
  canonicalAppDataDir: string,
  userHome: string,
  platform: NodeJS.Platform
): string[] {
  const candidates = [join(canonicalAppDataDir, PLUGIN_BIN_DIR)]
  if (userHome) {
    candidates.push(
      join(userHome, '.gemini', 'antigravity-cli', PLUGIN_BIN_DIR),
      join(userHome, '.gemini', 'antigravity', PLUGIN_BIN_DIR)
    )
  }
  const seen = new Set<string>()
  const unique: string[] = []
  for (const candidate of candidates) {
    const key = normalizePathKey(resolve(candidate), platform)
    if (!seen.has(key)) {
      seen.add(key)
      unique.push(candidate)
    }
  }
  return unique
}

async function publishTempFile(tmp: string, dst: string): Promise<void> {
  try {
    await linkFileWithoutOverwrite(tmp, dst)
  } catch (error) {
    if (!hasCode(error, ...LINK_FALLBACK)) {
      throw error
    }
    await fs.rename(tmp, dst)
  }
}

async function tryAtomicReflink(
  src: string,
  dst: string,
  atime: Date,
  mtime: Date
): Promise<boolean> {
  const tmp = join(dirname(dst), `.${basename(dst)}.${process.pid}-${randomUUID()}.tmp`)
  try {
    // Use FICLONE_FORCE so non-reflink filesystems (including macOS libuv) fall through to hardlinks
    // instead of silently making a full physical copy.
    await fs.copyFile(src, tmp, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE)
    await fs.utimes(tmp, atime, mtime).catch(() => undefined)
    await publishTempFile(tmp, dst)
    return true
  } catch (error) {
    if (hasCode(error, 'ENOENT')) {
      return true
    }
    if (hasCode(error, ...CLONE_FALLBACK)) {
      return false
    }
    throw error
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
  }
}

async function copyFileAtomically(
  src: string,
  dst: string,
  atime: Date,
  mtime: Date
): Promise<void> {
  const tmp = join(dirname(dst), `.${basename(dst)}.${process.pid}-${randomUUID()}.tmp`)
  try {
    await fs.copyFile(src, tmp, constants.COPYFILE_EXCL)
    await fs.utimes(tmp, atime, mtime).catch(() => undefined)
    await publishTempFile(tmp, dst)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) {
      throw error
    }
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
  }
}

async function placePluginBinary(src: string, dst: string): Promise<void> {
  const srcStat = await lstatSafe(src)
  if (!srcStat?.isFile()) {
    return
  }
  await fs.mkdir(dirname(dst), { recursive: true, mode: 0o700 })
  if (await tryAtomicReflink(src, dst, srcStat.atime, srcStat.mtime)) {
    return
  }
  try {
    await fs.link(src, dst)
    return
  } catch (error) {
    if (hasCode(error, 'EEXIST', 'ENOENT')) {
      return
    }
    if (!hasCode(error, ...LINK_FALLBACK)) {
      throw error
    }
  }
  try {
    await fs.symlink(src, dst, 'file')
    return
  } catch (error) {
    if (hasCode(error, 'EEXIST')) {
      return
    }
    if (!hasCode(error, ...LINK_FALLBACK)) {
      throw error
    }
  }
  await copyFileAtomically(src, dst, srcStat.atime, srcStat.mtime)
}

async function shouldSeedTarget(dst: string): Promise<boolean> {
  const current = await lstatSafe(dst)
  if (!current) {
    return true
  }
  if (!current.isSymbolicLink()) {
    return false
  }
  if (await statSafe(dst)) {
    return false
  }
  await fs.rm(dst, { force: true })
  return true
}

async function walkAndSeed(
  sourceDir: string,
  targetRoot: string,
  relDir: string,
  depth: number,
  seen: Set<string>,
  platform: NodeJS.Platform
): Promise<void> {
  const entries = await fs
    .readdir(sourceDir, { withFileTypes: true })
    .catch((error: unknown) => (hasCode(error, 'ENOENT', 'ENOTDIR') ? [] : Promise.reject(error)))
  for (const entry of entries) {
    if (isTransientEntry(entry.name) || entry.isSymbolicLink()) {
      continue
    }
    const srcPath = join(sourceDir, entry.name)
    const relPath = relDir ? join(relDir, entry.name) : entry.name
    if (entry.isDirectory()) {
      if (depth >= MAX_WALK_DEPTH) {
        continue
      }
      const dstSub = await lstatSafe(join(targetRoot, relPath))
      if (dstSub && (dstSub.isSymbolicLink() || !dstSub.isDirectory())) {
        continue
      }
      await walkAndSeed(srcPath, targetRoot, relPath, depth + 1, seen, platform)
      continue
    }
    if (!entry.isFile()) {
      continue
    }
    const key = normalizePathKey(relPath, platform)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const dstPath = join(targetRoot, relPath)
    if (await shouldSeedTarget(dstPath)) {
      await placePluginBinary(srcPath, dstPath)
    }
  }
}

export async function seedAntigravityPluginBin(input: {
  slotDir: string
  canonicalAppDataDir: string
  userHome: string
  platform: NodeJS.Platform
}): Promise<void> {
  const targetRoot = join(input.slotDir, PLUGIN_BIN_DIR)
  const existingTarget = await lstatSafe(targetRoot)
  if (existingTarget && (existingTarget.isSymbolicLink() || !existingTarget.isDirectory())) {
    return
  }
  const seen = new Set<string>()
  for (const sourceDir of resolvePluginBinSources(
    input.canonicalAppDataDir,
    input.userHome,
    input.platform
  )) {
    const sourceStat = await statSafe(sourceDir)
    if (!sourceStat?.isDirectory()) {
      continue
    }
    await walkAndSeed(sourceDir, targetRoot, '', 0, seen, input.platform)
  }
}
