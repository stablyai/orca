import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, rm, unlink, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { durableWriteTempPath, writeFileDurableIfCurrent } from '../filesystem/durable-file-write'
import {
  LOCAL_READ_OPEN_FLAGS,
  fileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { clearStaleAgyOverrideAuthStateAt } from './agy-acp-auth-state'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from './antigravity-cli-settings'

const PINNED_DIR_FLAGS =
  constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0)

const isMissingCode = (error: unknown): boolean => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function assertInsideRealRoot(realRoot: string, realTarget: string, label: string): void {
  const rel = relative(realRoot, realTarget)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Directory escapes Orca home: ${label}`)
  }
}

async function assertDirectoryUnchanged(
  realHome: string,
  segments: readonly string[],
  expectedDev: number,
  expectedIno: number
): Promise<void> {
  let current = realHome
  for (const segment of segments) {
    const step = join(current, segment)
    const entry = await lstat(step)
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error(`Directory changed during operation: ${step}`)
    }
    const resolved = await realpath(step)
    assertInsideRealRoot(realHome, resolved, step)
    current = resolved
  }
  const finalStats = await lstat(current)
  if (finalStats.dev !== expectedDev || finalStats.ino !== expectedIno) {
    throw new Error(`Directory identity changed during operation: ${current}`)
  }
}

/** Opens and pins `segments` under `home` without traversing symlinks. On Linux each step walks
 *  through `/proc/self/fd/<fd>` so concurrent symlink swaps cannot redirect writes or unlinks. */
export async function openPinnedSubdirectory(
  home: string,
  segments: readonly string[],
  options: { create: boolean; unlinkLeadingSymlink?: boolean; rejectLinks?: boolean },
  verifyHome?: (path: string) => Promise<void>
): Promise<{
  dirPath: string
  assertStillContained: () => Promise<void>
  close: () => Promise<void>
} | null> {
  const realHome = await realpath(home)
  if (process.platform === 'linux') {
    let currentHandle = await open(realHome, PINNED_DIR_FLAGS)
    try {
      await verifyHome?.(`/proc/self/fd/${currentHandle.fd}`)
      for (const segment of segments) {
        const stepPath = join(`/proc/self/fd/${currentHandle.fd}`, segment)
        let nextHandle: FileHandle | null = null
        try {
          nextHandle = await open(stepPath, PINNED_DIR_FLAGS)
        } catch (error: unknown) {
          const code = error instanceof Error && 'code' in error ? error.code : undefined
          const isSymlink =
            code === 'ELOOP' ||
            (code === 'ENOTDIR' && (await lstat(stepPath).catch(() => null))?.isSymbolicLink())
          if (isSymlink && !options.rejectLinks) {
            if (!options.create && !options.unlinkLeadingSymlink) {
              await currentHandle.close().catch(() => undefined)
              return null
            }
            await unlink(stepPath)
            if (!options.create) {
              await currentHandle.close().catch(() => undefined)
              return null
            }
            await mkdir(stepPath, { mode: 0o700 })
            nextHandle = await open(stepPath, PINNED_DIR_FLAGS)
          } else if (code === 'ENOENT') {
            if (!options.create) {
              await currentHandle.close().catch(() => undefined)
              return null
            }
            await mkdir(stepPath, { mode: 0o700 }).catch((mkdirError: unknown) => {
              const mkdirCode =
                mkdirError instanceof Error && 'code' in mkdirError ? mkdirError.code : undefined
              if (mkdirCode !== 'EEXIST') {
                throw mkdirError
              }
            })
            nextHandle = await open(stepPath, PINNED_DIR_FLAGS)
          } else {
            throw error
          }
        }
        await currentHandle.close().catch(() => undefined)
        currentHandle = nextHandle
      }
      const pinned = currentHandle
      return {
        dirPath: `/proc/self/fd/${pinned.fd}`,
        assertStillContained: async () => undefined,
        close: () => pinned.close().catch(() => undefined)
      }
    } catch (error) {
      await currentHandle.close().catch(() => undefined)
      throw error
    }
  }

  await verifyHome?.(realHome)
  let currentPath = realHome
  for (const segment of segments) {
    const stepPath = join(currentPath, segment)
    const entry = await lstat(stepPath).catch((error: unknown) => {
      if (isMissingCode(error)) {
        return null
      }
      throw error
    })
    if (!entry) {
      if (!options.create) {
        return null
      }
      await mkdir(stepPath, { mode: 0o700 })
    } else if (entry.isSymbolicLink() && !options.rejectLinks) {
      if (!options.create && !options.unlinkLeadingSymlink) {
        return null
      }
      await unlink(stepPath)
      if (!options.create) {
        return null
      }
      await mkdir(stepPath, { mode: 0o700 })
    } else if (!entry.isDirectory()) {
      throw new Error(`Expected directory at ${stepPath}`)
    }
    const resolvedStep = await realpath(stepPath)
    assertInsideRealRoot(realHome, resolvedStep, stepPath)
    currentPath = resolvedStep
  }
  if ((await realFolderUnderRoot(realHome, realHome, segments)) !== 'real') {
    throw new Error(`Directory escapes Orca home: ${join(realHome, ...segments)}`)
  }
  const pinnedStats = await lstat(currentPath)
  return {
    dirPath: currentPath,
    assertStillContained: () =>
      assertDirectoryUnchanged(realHome, segments, pinnedStats.dev, pinnedStats.ino),
    close: async () => undefined
  }
}

/** Bounded, non-symlink comparison against an existing destination regular file. */
async function destinationEqualsBytes(destinationPath: string, expected: Buffer): Promise<boolean> {
  if (process.platform === 'win32') {
    const linkStats = await lstat(destinationPath).catch(() => null)
    if (!linkStats || linkStats.isSymbolicLink() || !linkStats.isFile()) {
      return false
    }
  }
  const flags = LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0)
  const handle = await open(windowsFsPath(destinationPath), flags).catch(() => null)
  if (!handle) {
    return false
  }
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size !== expected.length) {
      return false
    }
    const existing = await readLocalFileBounded(handle, expected.length, stats.size)
    return existing.equals(expected)
  } catch {
    return false
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Removes `<home>/<subDir>/<fileName>` without traversing a symlinked `<home>/<subDir>`. */
export async function removeContainedSubdirectoryFile(
  home: string,
  subDir: string,
  fileName: string,
  assertCurrent?: () => void
): Promise<void> {
  const pinned = await openPinnedSubdirectory(home, [subDir], {
    create: false,
    unlinkLeadingSymlink: true
  })
  if (!pinned) {
    return
  }
  try {
    await pinned.assertStillContained()
    assertCurrent?.()
    await rm(join(pinned.dirPath, fileName), { force: true })
  } finally {
    await pinned.close()
  }
}

/** Reads a bounded regular user file; returns null when missing. */
export async function readBoundedUserFile(
  sourcePath: string,
  expected?: { dev: bigint; ino: bigint }
): Promise<Buffer | null> {
  const opened = await openLocalRegularFile(sourcePath).catch((error: unknown) => {
    if (isMissingCode(error)) {
      return null
    }
    throw error
  })
  if (!opened) {
    return null
  }
  try {
    if (expected) {
      const actual = await opened.handle.stat({ bigint: true })
      if (actual.dev !== expected.dev || actual.ino !== expected.ino) {
        throw new Error('Antigravity profile input changed')
      }
    }
    if (opened.stats.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
      throw fileTooLargeError(opened.stats.size, ANTIGRAVITY_SETTINGS_MAX_BYTES)
    }
    return await readLocalFileBounded(
      opened.handle,
      ANTIGRAVITY_SETTINGS_MAX_BYTES,
      opened.stats.size
    )
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

/** Writes `content` into `<home>/<subDir>/<fileName>` safely within the Orca home if changed. */
export async function writeBoundedUserBytes(
  home: string,
  subDir: string,
  fileName: string,
  content: Buffer,
  assertCurrent?: () => void
): Promise<boolean> {
  const pinned = await openPinnedSubdirectory(home, [subDir], { create: true })
  if (!pinned) {
    return false
  }
  try {
    const destinationPath = join(pinned.dirPath, fileName)
    if (await destinationEqualsBytes(destinationPath, content)) {
      return true
    }
    await pinned.assertStillContained()
    await writeFileDurableIfCurrent(
      durableWriteTempPath(destinationPath),
      destinationPath,
      content,
      () => {
        assertCurrent?.()
        return true
      },
      0o600
    )
    return true
  } finally {
    await pinned.close()
  }
}

/** Syncs a bounded user config file into an Orca-owned agy home; removes a stale copy when absent. */
export async function syncBoundedUserFile(
  home: string,
  subDir: string,
  fileName: string,
  sourcePath: string,
  assertCurrent?: () => void
): Promise<boolean> {
  const content = await readBoundedUserFile(sourcePath)
  if (!content) {
    await removeContainedSubdirectoryFile(home, subDir, fileName, assertCurrent)
    return false
  }
  return writeBoundedUserBytes(home, subDir, fileName, content, assertCurrent)
}

/** Clears stale `acp-auth-state.json` inside `<home>/<appDataDir>/cache` without traversing symlinks. */
export async function clearContainedStaleOverrideAuthState(
  home: string,
  appDataDir: string
): Promise<void> {
  const pinnedCache = await openPinnedSubdirectory(home, [appDataDir, 'cache'], {
    create: false
  }).catch(() => null)
  if (!pinnedCache) {
    return
  }
  try {
    await pinnedCache.assertStillContained()
    await clearStaleAgyOverrideAuthStateAt(join(pinnedCache.dirPath, 'acp-auth-state.json'))
  } finally {
    await pinnedCache.close()
  }
}
