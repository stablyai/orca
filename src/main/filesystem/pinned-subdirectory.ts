import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, unlink, type FileHandle } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { realFolderUnderRoot } from './real-folder-under-root'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'

const PINNED_DIR_FLAGS =
  constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0)

function assertInsideRealRoot(realRoot: string, realTarget: string, label: string): void {
  const rel = relative(realRoot, realTarget)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Directory escapes its root: ${label}`)
  }
}

async function assertDirectoryUnchanged(
  realRoot: string,
  segments: readonly string[],
  expectedDev: number,
  expectedIno: number
): Promise<void> {
  let current = realRoot
  for (const segment of segments) {
    const step = join(current, segment)
    const entry = await lstat(step)
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error(`Directory changed during operation: ${step}`)
    }
    const resolved = await realpath(step)
    assertInsideRealRoot(realRoot, resolved, step)
    current = resolved
  }
  const finalStats = await lstat(current)
  if (finalStats.dev !== expectedDev || finalStats.ino !== expectedIno) {
    throw new Error(`Directory identity changed during operation: ${current}`)
  }
}

/** Opens and pins `segments` under `root` without traversing symlinks. On Linux each step walks
 *  through `/proc/self/fd/<fd>` so concurrent symlink swaps cannot redirect writes or unlinks. */
export async function openPinnedSubdirectory(
  root: string,
  segments: readonly string[],
  options: { create: boolean; unlinkSymlink?: boolean; mode?: number }
): Promise<{
  dirPath: string
  assertStillContained: () => Promise<void>
  close: () => Promise<void>
} | null> {
  if (segments.some((part) => !part || part === '.' || part === '..' || basename(part) !== part)) {
    throw new Error('Expected relative directory segments.')
  }
  const mode = options.mode ?? 0o700
  const realRoot = await realpath(root)
  if (process.platform === 'linux') {
    let currentHandle: FileHandle = await open(realRoot, PINNED_DIR_FLAGS)
    try {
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
          if (isSymlink) {
            if (!options.unlinkSymlink) {
              await currentHandle.close().catch(() => undefined)
              return null
            }
            await unlink(stepPath)
            if (!options.create) {
              await currentHandle.close().catch(() => undefined)
              return null
            }
            await mkdir(stepPath, { mode })
            nextHandle = await open(stepPath, PINNED_DIR_FLAGS)
          } else if (code === 'ENOENT') {
            if (!options.create) {
              await currentHandle.close().catch(() => undefined)
              return null
            }
            await mkdir(stepPath, { mode }).catch((mkdirError: unknown) => {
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

  let currentPath = realRoot
  for (const segment of segments) {
    const stepPath = join(currentPath, segment)
    const entry = await lstat(stepPath).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (!entry) {
      if (!options.create) {
        return null
      }
      await mkdir(stepPath, { mode })
    } else if (entry.isSymbolicLink()) {
      if (!options.unlinkSymlink) {
        return null
      }
      await unlink(stepPath)
      if (!options.create) {
        return null
      }
      await mkdir(stepPath, { mode })
    } else if (!entry.isDirectory()) {
      throw new Error(`Expected directory at ${stepPath}`)
    }
    const resolvedStep = await realpath(stepPath)
    assertInsideRealRoot(realRoot, resolvedStep, stepPath)
    currentPath = resolvedStep
  }
  if ((await realFolderUnderRoot(realRoot, realRoot, segments)) !== 'real') {
    throw new Error(`Directory escapes its root: ${join(realRoot, ...segments)}`)
  }
  const pinnedStats = await lstat(currentPath)
  return {
    dirPath: currentPath,
    assertStillContained: () =>
      assertDirectoryUnchanged(realRoot, segments, pinnedStats.dev, pinnedStats.ino),
    close: async () => undefined
  }
}
