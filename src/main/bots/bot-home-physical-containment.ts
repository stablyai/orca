import { constants as fsConstants } from 'node:fs'
import { lstat, mkdir, open, realpath, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../shared/file-access/cross-platform-path'
import { getDiskBaselineSignature } from '../../shared/file-write/disk-baseline-signature'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import { durableWriteTempPath, writeTempFileDurable } from '../filesystem/durable-file-write'
import { runSerializedLocalFileWrite } from '../filesystem/local-file-io/local-disk-write-precondition'
import { readContainedRegularFileText, removeContainedTree } from './bot-home-contained-io'
import { verifyRealDirectoryIdentity, withPinnedRealDirectory } from './bot-home-pinned-directory'
export { containedBotHomeFilesystem } from './contained-bot-home-filesystem'
export * from './bot-home-contained-io'
export { withPinnedRealDirectory } from './bot-home-pinned-directory'

async function lstatIfPresent(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** Resolves `rootPath` through existing ancestors while refusing any symlink at `rootPath` itself. */
export async function resolvePhysicalRoot(rootPath: string): Promise<string> {
  const rootEntry = await lstatIfPresent(rootPath)
  if (rootEntry) {
    if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
      throw new Error('bot_home_symlink_escape')
    }
    return realpath(rootPath)
  }
  const missing: string[] = []
  let current = rootPath
  for (;;) {
    missing.unshift(basename(current))
    const parent = dirname(current)
    if (parent === current) {
      return rootPath
    }
    current = parent
    const parentStat = await stat(current).catch((error: unknown) => {
      if (errnoCodeOrUnknown(error) === 'ENOENT') {
        return null
      }
      throw error
    })
    if (parentStat) {
      if (!parentStat.isDirectory()) {
        throw new Error('bot_home_symlink_escape')
      }
      return join(await realpath(current), ...missing)
    }
  }
}

async function resolveRelativeThroughSystemAlias(
  realRoot: string,
  targetPath: string
): Promise<string | null> {
  const comparableRoot = normalizeRuntimePathForComparison(realRoot)
  const tail: string[] = []
  let current = targetPath
  for (;;) {
    const entry = await lstatIfPresent(current)
    if (entry) {
      const resolved = await realpath(current).catch(() => null)
      if (entry.isSymbolicLink()) {
        if (resolved !== null && normalizeRuntimePathForComparison(resolved) === comparableRoot) {
          throw new Error('bot_home_symlink_escape')
        }
        return null
      }
      if ((!entry.isDirectory() && tail.length > 0) || resolved === null) {
        return null
      }
      if (normalizeRuntimePathForComparison(resolved) === comparableRoot) {
        return tail.join('/')
      }
      if (relativePathInsideRoot(realRoot, resolved) === null) {
        return null
      }
    }
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    tail.unshift(basename(current))
    current = parent
  }
}

/** Verifies every existing segment from `rootPath` to `targetPath` is a real non-symlink entry inside `realRoot`. */
export async function resolvePhysicalPathUnderRoot(
  rootPath: string,
  targetPath: string
): Promise<string> {
  const realRoot = await resolvePhysicalRoot(rootPath)
  const rel =
    relativePathInsideRoot(rootPath, targetPath) ??
    relativePathInsideRoot(realRoot, targetPath) ??
    (await resolveRelativeThroughSystemAlias(realRoot, targetPath))
  if (rel === null) {
    throw new Error('bot_home_outside_root')
  }
  if (rel === '') {
    return realRoot
  }
  const segments = rel.split('/').filter(Boolean)
  for (let depth = 1; depth <= segments.length; depth += 1) {
    const candidate = join(realRoot, ...segments.slice(0, depth))
    const entry = await lstatIfPresent(candidate)
    if (!entry) {
      return join(realRoot, ...segments)
    }
    if (entry.isSymbolicLink() || (depth < segments.length && !entry.isDirectory())) {
      throw new Error('bot_home_symlink_escape')
    }
    const resolvedRel = relativePathInsideRoot(realRoot, await realpath(candidate))
    if (resolvedRel === null || resolvedRel.split('/').filter(Boolean).length !== depth) {
      throw new Error('bot_home_symlink_escape')
    }
  }
  return join(realRoot, ...segments)
}

export async function ensureRealDirectoryChain(
  targetDirPath: string,
  rootPath?: string
): Promise<void> {
  const realRoot = rootPath !== undefined ? await resolvePhysicalRoot(rootPath) : undefined
  const realTargetDir =
    rootPath !== undefined
      ? await resolvePhysicalPathUnderRoot(rootPath, targetDirPath)
      : await resolvePhysicalRoot(targetDirPath)
  if (await lstatIfPresent(realTargetDir)) {
    await verifyRealDirectoryIdentity(realTargetDir, realRoot)
    return
  }
  const parent = dirname(realTargetDir)
  const aboveRoot = realRoot !== undefined && relativePathInsideRoot(realRoot, parent) === null
  if (parent !== realTargetDir && (!aboveRoot || !(await lstatIfPresent(parent)))) {
    await ensureRealDirectoryChain(parent, aboveRoot ? undefined : realRoot)
  }
  await withPinnedRealDirectory(
    parent,
    aboveRoot ? undefined : realRoot,
    async (pinnedParent) => {
      await mkdir(join(pinnedParent, basename(realTargetDir))).catch((error: unknown) => {
        if (errnoCodeOrUnknown(error) !== 'EEXIST') {
          throw error
        }
      })
    },
    { createIfMissing: false, syncAfter: true }
  )
  await verifyRealDirectoryIdentity(realTargetDir, realRoot)
}

async function assertNoSymlinkLeaf(path: string, expectDirectory = false): Promise<number | null> {
  const entry = await lstatIfPresent(path)
  if (!entry) {
    return null
  }
  if (entry.isSymbolicLink() || (expectDirectory ? !entry.isDirectory() : entry.isDirectory())) {
    throw new Error('bot_home_symlink_escape')
  }
  return entry.mode & 0o777
}

/** Stages and publishes inside a handle-pinned real parent directory without following symlinks. */
export async function writeRealFileAtomic(
  targetPath: string,
  content: string | Uint8Array,
  options?: { exclusive?: boolean; realRoot?: string }
): Promise<boolean> {
  const rootPath = options?.realRoot
  const realPath =
    rootPath !== undefined ? await resolvePhysicalPathUnderRoot(rootPath, targetPath) : targetPath
  return withPinnedRealDirectory(
    dirname(realPath),
    rootPath,
    async (pinnedDir) => {
      const targetInPinned = join(pinnedDir, basename(realPath))
      const existingMode = await assertNoSymlinkLeaf(targetInPinned)
      if (options?.exclusive) {
        const flags =
          fsConstants.O_CREAT |
          fsConstants.O_EXCL |
          fsConstants.O_WRONLY |
          (fsConstants.O_NOFOLLOW ?? 0)
        let handle: Awaited<ReturnType<typeof open>> | null = null
        try {
          handle = await open(targetInPinned, flags, 0o666)
          await handle.writeFile(content)
          await handle.sync()
          await handle.close()
          return true
        } catch (error) {
          await handle?.close().catch(() => {})
          const code = errnoCodeOrUnknown(error)
          if (code === 'ELOOP') {
            throw new Error('bot_home_symlink_escape')
          }
          if (code === 'EEXIST') {
            await assertNoSymlinkLeaf(targetInPinned)
            return false
          }
          throw error
        }
      }
      const tmpInPinned = durableWriteTempPath(targetInPinned)
      let renamed = false
      try {
        await writeTempFileDurable(tmpInPinned, content, existingMode ?? undefined)
        await assertNoSymlinkLeaf(targetInPinned)
        renamed = await renameFileWithWindowsRetryAsync(tmpInPinned, targetInPinned)
        return renamed
      } finally {
        if (!renamed) {
          await rm(tmpInPinned, { force: true }).catch(() => {})
        }
      }
    },
    { syncAfter: true }
  )
}

/** Compares and replaces `realPath` under the shared editor path/inode lock while preserving mode and durability. */
export async function replaceRealTextIfUnchanged(
  realPath: string,
  expected: string,
  next: string,
  readCurrent: (path: string) => Promise<string | null> = (path) =>
    readContainedRegularFileText(path, options?.realRoot),
  options?: { realRoot?: string }
): Promise<boolean> {
  return runSerializedLocalFileWrite(
    realPath,
    async () => {
      const target =
        options?.realRoot !== undefined
          ? await resolvePhysicalPathUnderRoot(options.realRoot, realPath)
          : realPath
      await assertNoSymlinkLeaf(target)
      const current = await readCurrent(target)
      if (
        current === null ||
        getDiskBaselineSignature(current) !== getDiskBaselineSignature(expected)
      ) {
        return false
      }
      return writeRealFileAtomic(target, next, { realRoot: options?.realRoot })
    },
    () => false
  )
}

export async function makeRealDirectory(realPath: string, realRoot?: string): Promise<void> {
  await ensureRealDirectoryChain(realPath, realRoot)
}

export async function reserveRealDirectory(
  targetPath: string,
  rootPath?: string
): Promise<boolean> {
  const realRoot = rootPath !== undefined ? await resolvePhysicalRoot(rootPath) : undefined
  const realPath =
    rootPath !== undefined ? await resolvePhysicalPathUnderRoot(rootPath, targetPath) : targetPath
  const parent = dirname(realPath)
  if (parent === realPath) {
    return false
  }
  const aboveRoot = realRoot !== undefined && relativePathInsideRoot(realRoot, parent) === null
  const created = await withPinnedRealDirectory(
    parent,
    aboveRoot ? undefined : realRoot,
    async (pinnedParent) => {
      const targetInPinned = join(pinnedParent, basename(realPath))
      const existing = await lstatIfPresent(targetInPinned)
      if (existing) {
        if (existing.isSymbolicLink()) {
          throw new Error('bot_home_symlink_escape')
        }
        return false
      }
      try {
        await mkdir(targetInPinned)
        return true
      } catch (error) {
        if (errnoCodeOrUnknown(error) === 'EEXIST') {
          await assertNoSymlinkLeaf(targetInPinned, true)
          return false
        }
        throw error
      }
    },
    { syncAfter: true }
  )
  if (created) {
    await verifyRealDirectoryIdentity(realPath, realRoot)
  }
  return created
}

export async function removeRealTree(realPath: string, realRoot?: string): Promise<void> {
  await removeContainedTree(realPath, realRoot)
}
