import type { Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { checkOutCheckpointFiles } from './git-checkpoint-blobs'
import { runCheckpointGit } from './git-checkpoint-env'
import { hashDiskAsGitBlob } from './git-checkpoint-file-identity'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import type { SeededRestoreContext } from './git-checkpoint-restore-context'

const STAT_CONCURRENCY = 32
// Git's default core.bigFileThreshold: past it hashing is slow enough to stall the rewind.
const HASH_MAX_BYTES = 512 * 1024 * 1024

/**
 * Returns those of the untracked `files` that existed before the checkpoint without being in it, and
 * those whose age is unknown because the host cannot open their name.
 * A folder the checkpoint does not know that holds one is the user's, so its other older files count
 * too, even with the content of a checkpoint file. Only if the restore wrote that file back is its
 * older copy taken for the file itself, moved here by the agent.
 */
export type FindOlderFiles = (files: readonly string[]) => Promise<Set<string>>

const FILES_PER_TURN = 5_000

/** Visits the files of a renamed dependency folder, easily 50,000, without blocking the main process. */
export async function forEachFile<T>(files: Iterable<T>, visit: (file: T) => void): Promise<void> {
  let visited = 0
  for (const file of files) {
    visit(file)
    if (++visited % FILES_PER_TURN === 0) {
      await yieldToEventLoop()
    }
  }
}

type StatedFile = { baseDir: string; relPath: string; hostPath: string; stats: Stats }

function existedBefore(stats: Stats, capturedAtMs: number, wslDistro: string | undefined): boolean {
  if (!(stats.isFile() || stats.isSymbolicLink()) || stats.mtimeMs >= capturedAtMs) {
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

/** Finds files the checkpoint does not hold and the agent did not make, e.g. in an ignored folder it renamed. */
export function createOlderFilesFinder(input: {
  ctx: SeededRestoreContext
  /** Of every repository in the workspace: a file from one checkpoint may sit in another repository. */
  allCtxs: readonly SeededRestoreContext[]
  /** Prepended to the given files to make them relative to the top level. */
  pathPrefix: string
  /** When the checkpoint was taken; without it no file counts as older. */
  capturedAtMs: number | undefined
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
        if (!isDefinitiveAbsence(error)) {
          throw error
        }
        return []
      }
    })
    return stated.flat()
  }

  /**
   * Hashes the bytes on disk, since a clean filter can drop content that only this file has. Without
   * a hash the file is kept: a leftover copy is better than a lost file.
   */
  const hashFiles = async (files: readonly StatedFile[]): Promise<Map<StatedFile, string>> => {
    const bytes = files.reduce((total, { stats }) => total + stats.size, 0)
    if (files.length === 0 || bytes > HASH_MAX_BYTES) {
      return new Map()
    }
    await yieldToEventLoop()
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
      const oid = await hashDiskAsGitBlob({ ...link, wslDistro }, ctx.commitOid.length)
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
      for (const file of await listCheckpointFiles(checkpoint)) {
        if (file.stats.isFile() && unmatchedSizes.has(file.stats.size)) {
          originals.push(file)
          if (checkpoint.restoredPaths?.has(file.relPath)) {
            restoredOriginals.push(file)
          }
        }
      }
    }
    if (originals.length === 0) {
      return { copies, moved }
    }
    const originalSizes = new Set(originals.map(({ stats }) => stats.size))
    const sameSize = unmatched.filter(({ stats }) => originalSizes.has(stats.size))
    const rawOids = await hashFiles([...sameSize, ...originals])
    const originalOids = new Set(originals.flatMap((file) => rawOids.get(file) ?? []))
    const restoredOids = new Set(restoredOriginals.flatMap((file) => rawOids.get(file) ?? []))
    await forEachFile(sameSize, (file) => {
      const oid = rawOids.get(file) ?? ''
      if (originalOids.has(oid)) {
        copies.add(file)
      }
      if (restoredOids.has(oid)) {
        moved.add(file)
      }
    })
    return { copies, moved }
  }

  return async (files) => {
    await yieldToEventLoop()
    const unknown = files.filter((file) => !found.has(file))
    const older = (
      await statFiles(
        topTarget.cwd,
        unknown.map((file) => `${pathPrefix}${file}`),
        (relPath) => found.add(relPath.slice(pathPrefix.length))
      )
    ).filter(({ stats }) => existedBefore(stats, capturedAtMs, wslDistro))
    const { copies, moved } = await findCheckpointCopies(older)
    const copiesOfUnmoved: string[] = []
    await forEachFile(older, (entry) => {
      const file = entry.relPath.slice(pathPrefix.length)
      if (!copies.has(entry)) {
        found.add(file)
      } else if (!moved.has(entry)) {
        copiesOfUnmoved.push(file)
      }
    })
    if (copiesOfUnmoved.length > 0 && found.size > 0) {
      const { folders } = await ctx.readCheckpointBlobs()
      const userFolders = new Set(
        [...found].map((file) => newFolderOf(`${pathPrefix}${file}`, folders))
      )
      for (const file of copiesOfUnmoved) {
        const folder = newFolderOf(`${pathPrefix}${file}`, folders)
        if (folder !== undefined && userFolders.has(folder)) {
          found.add(file)
        }
      }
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
