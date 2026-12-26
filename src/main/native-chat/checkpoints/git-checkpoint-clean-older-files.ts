import type { Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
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
 * Returns those of the untracked `files` that existed before the checkpoint without being in it.
 * A wholly untracked folder of `folders` (each ending in a slash) that holds one is the user's, so
 * its other older files count too, even with the content of a checkpoint file.
 */
export type FindOlderFiles = (
  files: readonly string[],
  folders?: readonly string[]
) => Promise<Set<string>>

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

function folderOf(file: string, folders: ReadonlySet<string>): string | undefined {
  for (let slash = file.indexOf('/'); slash !== -1; slash = file.indexOf('/', slash + 1)) {
    const folder = file.slice(0, slash + 1)
    if (folders.has(folder)) {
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
  /** Config that makes Git hash files the way capture stored them. */
  gitArgs: readonly string[]
}): FindOlderFiles | undefined {
  const { ctx, pathPrefix, capturedAtMs } = input
  const { topTarget, wslDistro, scratchEnv } = ctx
  if (capturedAtMs === undefined) {
    return undefined
  }
  // Later clean passes must not hash these again.
  const found = new Set<string>()

  const statFiles = async (baseDir: string, relPaths: readonly string[]): Promise<StatedFile[]> => {
    const stated = await mapWithConcurrency(relPaths, STAT_CONCURRENCY, async (relPath) => {
      const resolved = resolveContainedHostTarget(baseDir, relPath, wslDistro)
      if (!resolved) {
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

  /** Without a hash the file is kept: a leftover copy is better than a lost file. */
  const hashFiles = async (
    files: readonly StatedFile[],
    raw: boolean
  ): Promise<Map<StatedFile, string>> => {
    const bytes = files.reduce((total, { stats }) => total + stats.size, 0)
    if (files.length === 0 || bytes > HASH_MAX_BYTES) {
      return new Map()
    }
    const gitPaths = files.map(({ baseDir, relPath }) => (raw ? `${baseDir}/${relPath}` : relPath))
    const hashed = await runCheckpointGit(
      topTarget,
      [...input.gitArgs, 'hash-object', ...(raw ? ['--no-filters'] : []), '--stdin-paths'],
      {
        env: scratchEnv,
        stdin: `${gitPaths.map(quoteStdinPath).join('\n')}\n`,
        maxBuffer: Math.max(files.length * 80, 65_536)
      }
    ).catch(() => undefined)
    const oids = hashed?.stdout.split(/\r?\n/).filter((line) => line.length > 0) ?? []
    return oids.length === files.length
      ? new Map(files.map((file, index) => [file, oids[index]!]))
      : new Map()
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

  const findCheckpointCopies = async (older: readonly StatedFile[]): Promise<Set<StatedFile>> => {
    const copies = new Set<StatedFile>()
    if (older.length === 0) {
      return copies
    }
    const regular = older.filter(({ stats }) => stats.isFile())
    const oids = await hashFiles(regular, false)
    const links = older.filter(({ stats }) => stats.isSymbolicLink())
    await mapWithConcurrency(links, STAT_CONCURRENCY, async (link) => {
      const oid = await hashDiskAsGitBlob({ ...link, wslDistro }, ctx.commitOid.length)
      if (oid) {
        oids.set(link, oid)
      }
    })
    for (const checkpoint of input.allCtxs) {
      const blobs = await checkpoint.readCheckpointBlobs()
      for (const [file, oid] of oids) {
        if (blobs.oids.has(oid)) {
          copies.add(file)
        }
      }
    }
    // Attributes set for the old path no longer apply here, so also compare the bytes on disk.
    const unmatched = regular.filter((file) => !copies.has(file))
    if (unmatched.length === 0) {
      return copies
    }
    const unmatchedSizes = new Set(unmatched.map(({ stats }) => stats.size))
    const originals: StatedFile[] = []
    for (const checkpoint of input.allCtxs) {
      for (const file of await listCheckpointFiles(checkpoint)) {
        if (file.stats.isFile() && unmatchedSizes.has(file.stats.size)) {
          originals.push(file)
        }
      }
    }
    if (originals.length === 0) {
      return copies
    }
    const originalSizes = new Set(originals.map(({ stats }) => stats.size))
    const sameSize = unmatched.filter(({ stats }) => originalSizes.has(stats.size))
    const rawOids = await hashFiles([...sameSize, ...originals], true)
    const originalOids = new Set(originals.flatMap((file) => rawOids.get(file) ?? []))
    for (const file of sameSize) {
      if (originalOids.has(rawOids.get(file) ?? '')) {
        copies.add(file)
      }
    }
    return copies
  }

  return async (files, folders = []) => {
    const unknown = files.filter((file) => !found.has(file))
    const older = (
      await statFiles(
        topTarget.cwd,
        unknown.map((file) => `${pathPrefix}${file}`)
      )
    ).filter(({ stats }) => existedBefore(stats, capturedAtMs, wslDistro))
    const copies = await findCheckpointCopies(older)
    const copiedFiles: string[] = []
    for (const entry of older) {
      const file = entry.relPath.slice(pathPrefix.length)
      if (copies.has(entry)) {
        copiedFiles.push(file)
      } else {
        found.add(file)
      }
    }
    if (copiedFiles.length > 0 && found.size > 0) {
      const untrackedFolders = new Set(folders)
      const userFolders = new Set([...found].map((file) => folderOf(file, untrackedFolders)))
      for (const file of copiedFiles) {
        const folder = folderOf(file, untrackedFolders)
        if (folder !== undefined && userFolders.has(folder)) {
          found.add(file)
        }
      }
    }
    return new Set(files.filter((file) => found.has(file)))
  }
}
