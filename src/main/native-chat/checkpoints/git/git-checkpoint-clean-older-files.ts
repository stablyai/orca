import type { Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { checkOutCheckpointFiles } from './git-checkpoint-blobs'
import { runCheckpointGit } from './git-checkpoint-env'
import { readDistroLinks } from './git-checkpoint-distro-links'
import {
  hashDiskAsGitBlob,
  hashLinkTargetAsGitBlob,
  isUnreadableLinkError
} from './git-checkpoint-file-identity'
import { forEachFile } from './git-checkpoint-file-slices'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import type { SeededRestoreContext } from './git-checkpoint-restore-context'

const STAT_CONCURRENCY = 32
// Git's default core.bigFileThreshold: past it hashing is slow enough to stall the rewind.
const HASH_MAX_BYTES = 512 * 1024 * 1024

/**
 * Returns those of the untracked `files` that existed before the checkpoint without being in it, and
 * those whose age is unknown because the host cannot open their name or the checkpoint has no time.
 * A folder the checkpoint does not know that holds one is the user's, so its other older files count
 * too, even with the content of a checkpoint file. Only if the restore wrote that file back is its
 * older copy taken for the file itself, moved here by the agent. Its files that were only written to
 * since, such as a database, count as well.
 */
export type FindOlderFiles = (files: readonly string[]) => Promise<Set<string>>

type FileStats = Pick<Stats, 'mtimeMs' | 'ctimeMs' | 'birthtimeMs' | 'nlink' | 'size'> & {
  isFile: () => boolean
  isSymbolicLink: () => boolean
}

type StatedFile = {
  baseDir: string
  relPath: string
  hostPath: string
  stats: FileStats
  /** Of a Linux link, which Windows can't read. */
  linkTarget?: string
}

function mayHaveExistedBefore(
  stats: FileStats,
  capturedAtMs: number | null,
  wslDistro: string | undefined
): boolean {
  if (!(stats.isFile() || stats.isSymbolicLink())) {
    return false
  }
  if (capturedAtMs === null) {
    return true
  }
  if (stats.mtimeMs >= capturedAtMs) {
    return false
  }
  if (stats.ctimeMs < capturedAtMs) {
    return true
  }
  // Moving a file renews only its ctime. macOS clones copy the creation time, and package managers
  // hard-link cached files, so neither proves that the agent did not add the file.
  return (
    process.platform !== 'darwin' &&
    !wslDistro &&
    stats.nlink === 1 &&
    stats.birthtimeMs > 0 &&
    stats.birthtimeMs < capturedAtMs
  )
}

/** Made before the checkpoint but written to since. Alone it may be a tracked file the agent moved and edited. */
function wasWrittenSince(
  stats: FileStats,
  capturedAtMs: number | null,
  wslDistro: string | undefined
): boolean {
  return (
    stats.isFile() &&
    capturedAtMs !== null &&
    !wslDistro &&
    stats.mtimeMs >= capturedAtMs &&
    stats.birthtimeMs > 0 &&
    stats.birthtimeMs < capturedAtMs
  )
}

function quoteStdinPath(gitPath: string): string {
  return /^"|[\r\n]/.test(gitPath)
    ? `"${gitPath.replace(/["\\]/g, '\\$&').replaceAll('\r', '\\r').replaceAll('\n', '\\n')}"`
    : gitPath
}

/** The topmost folder of `relPath` that is not among `knownFolders`, which end in a slash. */
function newFolderOf(relPath: string, knownFolders: ReadonlySet<string>): string | undefined {
  for (let slash = relPath.indexOf('/'); slash !== -1; slash = relPath.indexOf('/', slash + 1)) {
    const folder = relPath.slice(0, slash + 1)
    if (!knownFolders.has(folder)) {
      return folder
    }
  }
  return undefined
}

/** Asks the distro about Linux links, which Windows can't look at. */
async function statDistroLinks(
  files: readonly Omit<StatedFile, 'stats'>[],
  onUnreadableName: (relPath: string) => void
): Promise<StatedFile[]> {
  const links = await readDistroLinks(files.map(({ hostPath }) => hostPath))
  const stated: StatedFile[] = []
  await forEachFile(files, (file) => {
    const link = links.get(file.hostPath)
    if (!link) {
      onUnreadableName(file.relPath)
      return
    }
    const { target, mtimeMs, ctimeMs } = link
    stated.push({
      ...file,
      linkTarget: target,
      stats: {
        mtimeMs,
        ctimeMs,
        birthtimeMs: 0,
        nlink: 1,
        size: 0,
        isFile: () => false,
        isSymbolicLink: () => true
      }
    })
  })
  return stated
}

/** Finds files the checkpoint does not hold and the agent did not make, e.g. in an ignored folder it renamed. */
export function createOlderFilesFinder(input: {
  ctx: SeededRestoreContext
  /** Of every repository in the workspace: a file from one checkpoint may sit in another repository. */
  allCtxs: readonly SeededRestoreContext[]
  /** Prepended to the given files to make them relative to the top level. */
  pathPrefix: string
  /** When the checkpoint was taken; null when unknown, so any file may be older. */
  capturedAtMs: number | null | undefined
  /** Config that makes Git write files the way the restore does. */
  gitArgs: readonly string[]
}): FindOlderFiles | undefined {
  const { ctx, pathPrefix, capturedAtMs } = input
  const { topTarget, wslDistro, scratchEnv } = ctx
  if (capturedAtMs === undefined) {
    return undefined
  }
  // Later clean passes must not hash these again.
  const found = new Set<string>()

  const statFiles = async (
    baseDir: string,
    relPaths: readonly string[],
    onUnreadableName?: (relPath: string) => void
  ): Promise<StatedFile[]> => {
    const distroLinks: Omit<StatedFile, 'stats'>[] = []
    const stated = await mapWithConcurrency(relPaths, STAT_CONCURRENCY, async (relPath) => {
      const resolved = resolveContainedHostTarget(baseDir, relPath, wslDistro)
      // Git output is decoded as UTF-8, so U+FFFD stands for a byte the path has lost.
      if (!resolved || relPath.includes('\uFFFD')) {
        onUnreadableName?.(relPath)
        // Nothing else is awaited here, so thousands of such names would block the main process.
        await yieldToEventLoop()
        return []
      }
      try {
        const stats = await lstat(resolved.hostPath)
        return [{ baseDir, relPath, hostPath: resolved.hostPath, stats }]
      } catch (error) {
        if (isUnreadableLinkError(error, resolved.hostPath)) {
          distroLinks.push({ baseDir, relPath, hostPath: resolved.hostPath })
        } else if (!isDefinitiveAbsence(error)) {
          throw error
        }
        return []
      }
    })
    const files: StatedFile[] = stated.flat()
    // Of the checkpoint's own files, only regular ones are compared.
    if (!onUnreadableName || distroLinks.length === 0) {
      return files
    }
    return files.concat(await statDistroLinks(distroLinks, onUnreadableName))
  }

  /**
   * Hashes the bytes on disk, since a clean filter can drop content that only this file has. Without
   * a hash the file is kept: a leftover copy is better than a lost file.
   */
  const hashFiles = async (files: readonly StatedFile[]): Promise<Map<StatedFile, string>> => {
    await yieldToEventLoop()
    const bytes = files.reduce((total, { stats }) => total + stats.size, 0)
    if (files.length === 0 || bytes > HASH_MAX_BYTES) {
      return new Map()
    }
    const stdinLines: string[] = []
    await forEachFile(files, ({ baseDir, relPath }) => {
      stdinLines.push(`${quoteStdinPath(`${baseDir}/${relPath}`)}\n`)
    })
    const hashed = await runCheckpointGit(
      topTarget,
      [...input.gitArgs, 'hash-object', '--no-filters', '--stdin-paths'],
      {
        env: scratchEnv,
        stdin: stdinLines.join(''),
        maxBuffer: Math.max(files.length * 80, 65_536)
      }
    ).catch(() => undefined)
    const oids = hashed?.stdout.split(/\r?\n/).filter((line) => line.length > 0) ?? []
    const oidByFile = new Map<StatedFile, string>()
    if (oids.length === files.length) {
      await forEachFile(files.entries(), ([index, file]) => oidByFile.set(file, oids[index]!))
    }
    return oidByFile
  }

  /** The checkpoint's files in their working-tree form, as far as it is known. */
  const listCheckpointFiles = async (checkpoint: SeededRestoreContext): Promise<StatedFile[]> => {
    const { unrestoredPaths } = checkpoint
    if (!unrestoredPaths) {
      return []
    }
    const { oidByPath } = await checkpoint.readCheckpointBlobs()
    const onDisk = [...oidByPath.keys()].filter((relPath) => !unrestoredPaths.has(relPath))
    const files = await statFiles(checkpoint.topTarget.cwd, onDisk)
    if (checkpoint !== ctx || unrestoredPaths.size === 0) {
      return files
    }
    const checkoutDir = await checkOutCheckpointFiles({
      ctx,
      gitArgs: input.gitArgs,
      paths: [...unrestoredPaths],
      maxBytes: HASH_MAX_BYTES
    }).catch(() => null)
    return checkoutDir ? [...files, ...(await statFiles(checkoutDir, [...unrestoredPaths]))] : files
  }

  /** `moved` holds the copies of files the restore wrote back. */
  const findCheckpointCopies = async (
    older: readonly StatedFile[]
  ): Promise<{ copies: Set<StatedFile>; moved: Set<StatedFile> }> => {
    const copies = new Set<StatedFile>()
    const moved = new Set<StatedFile>()
    if (older.length === 0) {
      return { copies, moved }
    }
    const regular = older.filter(({ stats }) => stats.isFile())
    const oids = await hashFiles(regular)
    const links = older.filter(({ stats }) => stats.isSymbolicLink())
    await mapWithConcurrency(links, STAT_CONCURRENCY, async (link) => {
      const oid =
        link.linkTarget === undefined
          ? await hashDiskAsGitBlob({ ...link, wslDistro }, ctx.commitOid.length)
          : hashLinkTargetAsGitBlob(link.linkTarget, ctx.commitOid.length)
      if (oid) {
        oids.set(link, oid)
      }
    })
    for (const checkpoint of input.allCtxs) {
      const blobs = await checkpoint.readCheckpointBlobs()
      const restoredOids = new Set(
        [...(checkpoint.restoredPaths ?? [])].map((relPath) => blobs.oidByPath.get(relPath))
      )
      await forEachFile(oids, ([file, oid]) => {
        if (blobs.oids.has(oid)) {
          copies.add(file)
        }
        if (restoredOids.has(oid)) {
          moved.add(file)
        }
      })
    }
    // A checkout can change the bytes, e.g. line endings, so also compare with the files on disk.
    const unmatched = regular.filter((file) => !copies.has(file))
    if (unmatched.length === 0) {
      return { copies, moved }
    }
    const unmatchedSizes = new Set(unmatched.map(({ stats }) => stats.size))
    const originals: StatedFile[] = []
    const restoredOriginals: StatedFile[] = []
    for (const checkpoint of input.allCtxs) {
      await forEachFile(await listCheckpointFiles(checkpoint), (file) => {
        if (file.stats.isFile() && unmatchedSizes.has(file.stats.size)) {
          originals.push(file)
          if (checkpoint.restoredPaths?.has(file.relPath)) {
            restoredOriginals.push(file)
          }
        }
      })
    }
    if (originals.length === 0) {
      return { copies, moved }
    }
    const originalSizes = new Set(originals.map(({ stats }) => stats.size))
    const sameSize = unmatched.filter(({ stats }) => originalSizes.has(stats.size))
    const rawOids = await hashFiles([...sameSize, ...originals])
    const originalOids = new Set<string | undefined>()
    const restoredOids = new Set<string | undefined>()
    await forEachFile(originals, (file) => originalOids.add(rawOids.get(file)))
    await forEachFile(restoredOriginals, (file) => restoredOids.add(rawOids.get(file)))
    await forEachFile(sameSize, (file) => {
      const oid = rawOids.get(file)
      if (oid && originalOids.has(oid)) {
        copies.add(file)
      }
      if (oid && restoredOids.has(oid)) {
        moved.add(file)
      }
    })
    return { copies, moved }
  }

  return async (files) => {
    await yieldToEventLoop()
    const unknown = files.filter((file) => !found.has(file))
    const stated = await statFiles(
      topTarget.cwd,
      unknown.map((file) => `${pathPrefix}${file}`),
      (relPath) => found.add(relPath.slice(pathPrefix.length))
    )
    const older: StatedFile[] = []
    const keptInUserFolders: string[] = []
    await forEachFile(stated, (entry) => {
      if (mayHaveExistedBefore(entry.stats, capturedAtMs, wslDistro)) {
        older.push(entry)
      } else if (wasWrittenSince(entry.stats, capturedAtMs, wslDistro)) {
        keptInUserFolders.push(entry.relPath.slice(pathPrefix.length))
      }
    })
    const { copies, moved } = await findCheckpointCopies(older)
    await forEachFile(older, (entry) => {
      const file = entry.relPath.slice(pathPrefix.length)
      if (!copies.has(entry)) {
        found.add(file)
      } else if (!moved.has(entry)) {
        keptInUserFolders.push(file)
      }
    })
    if (keptInUserFolders.length > 0 && found.size > 0) {
      const { folders } = await ctx.readCheckpointBlobs()
      const userFolders = new Set<string | undefined>()
      await forEachFile(found, (file) =>
        userFolders.add(newFolderOf(`${pathPrefix}${file}`, folders))
      )
      await forEachFile(keptInUserFolders, (file) => {
        const folder = newFolderOf(`${pathPrefix}${file}`, folders)
        if (folder !== undefined && userFolders.has(folder)) {
          found.add(file)
        }
      })
    }
    const olderFiles = new Set<string>()
    await forEachFile(files, (file) => {
      if (found.has(file)) {
        olderFiles.add(file)
      }
    })
    return olderFiles
  }
}
