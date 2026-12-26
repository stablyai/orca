import type { Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { hashDiskAsGitBlob } from './git-checkpoint-file-identity'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

const STAT_CONCURRENCY = 32
// Git's default core.bigFileThreshold: past it hashing is slow enough to stall the rewind.
const HASH_MAX_BYTES = 512 * 1024 * 1024

/** Returns those of the untracked `files` that existed before the checkpoint without being in it. */
export type FindOlderFiles = (files: readonly string[]) => Promise<Set<string>>

type StatedFile = { file: string; relFromTop: string; hostPath: string; stats: Stats }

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

function quoteStdinPath(relPath: string): string {
  return /^"|[\r\n]/.test(relPath)
    ? `"${relPath.replace(/["\\]/g, '\\$&').replaceAll('\r', '\\r').replaceAll('\n', '\\n')}"`
    : relPath
}

/** Finds files the checkpoint does not hold and the agent did not make, e.g. in an ignored folder it renamed. */
export function createOlderFilesFinder(input: {
  topTarget: CheckpointGitTarget
  wslDistro: string | undefined
  /** Prepended to the given files to make them relative to the top level. */
  pathPrefix: string
  /** When the checkpoint was taken; without it no file counts as older. */
  capturedAtMs: number | undefined
  /** Config that makes Git hash files the way capture stored them. */
  gitArgs: readonly string[]
  env: NodeJS.ProcessEnv
  /** Blobs the restore writes back: a file with one of them sits in a renamed tracked folder. */
  restoredBlobOids: readonly (string | undefined)[]
  /** Files already written back, from the top level. */
  restoredPaths: readonly string[]
}): FindOlderFiles | undefined {
  const { topTarget, wslDistro, pathPrefix, capturedAtMs } = input
  if (capturedAtMs === undefined) {
    return undefined
  }
  const restoredOids = new Set(input.restoredBlobOids.filter((oid) => oid !== undefined))
  const [anyRestoredOid] = restoredOids
  // Later clean passes must not hash these again.
  const found = new Set<string>()

  const statFiles = async (files: readonly string[], prefix: string): Promise<StatedFile[]> => {
    const stated = await mapWithConcurrency(files, STAT_CONCURRENCY, async (file) => {
      const relFromTop = `${prefix}${file}`
      const resolved = resolveContainedHostTarget(topTarget.cwd, relFromTop, wslDistro)
      if (!resolved) {
        return []
      }
      try {
        const stats = await lstat(resolved.hostPath)
        return [{ file, relFromTop, hostPath: resolved.hostPath, stats }]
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
    hashArgs: readonly string[]
  ): Promise<Map<StatedFile, string>> => {
    const bytes = files.reduce((total, { stats }) => total + stats.size, 0)
    if (files.length === 0 || bytes > HASH_MAX_BYTES) {
      return new Map()
    }
    const hashed = await runCheckpointGit(
      topTarget,
      [...input.gitArgs, 'hash-object', ...hashArgs, '--stdin-paths'],
      {
        env: input.env,
        stdin: `${files.map(({ relFromTop }) => quoteStdinPath(relFromTop)).join('\n')}\n`,
        maxBuffer: Math.max(files.length * 80, 65_536)
      }
    ).catch(() => undefined)
    const oids = hashed?.stdout.split(/\r?\n/).filter((line) => line.length > 0) ?? []
    return oids.length === files.length
      ? new Map(files.map((file, index) => [file, oids[index]!]))
      : new Map()
  }

  const findRestoredCopies = async (older: readonly StatedFile[]): Promise<Set<StatedFile>> => {
    const copies = new Set<StatedFile>()
    if (anyRestoredOid === undefined) {
      return copies
    }
    const links = older.filter(({ stats }) => stats.isSymbolicLink())
    const regular = older.filter(({ stats }) => stats.isFile())
    await mapWithConcurrency(links, STAT_CONCURRENCY, async (link) => {
      const { relFromTop: relPath, hostPath } = link
      const oid = await hashDiskAsGitBlob(
        { baseDir: topTarget.cwd, relPath, hostPath, wslDistro },
        anyRestoredOid.length
      )
      if (oid && restoredOids.has(oid)) {
        copies.add(link)
      }
    })
    for (const [file, oid] of await hashFiles(regular, [])) {
      if (restoredOids.has(oid)) {
        copies.add(file)
      }
    }
    // Attributes set for the old path no longer apply here, so also compare with the files written back.
    const unmatched = regular.filter((file) => !copies.has(file))
    if (unmatched.length === 0 || input.restoredPaths.length === 0) {
      return copies
    }
    const unmatchedSizes = new Set(unmatched.map(({ stats }) => stats.size))
    const restored = (await statFiles(input.restoredPaths, '')).filter(
      ({ stats }) => stats.isFile() && unmatchedSizes.has(stats.size)
    )
    if (restored.length === 0) {
      return copies
    }
    const restoredSizes = new Set(restored.map(({ stats }) => stats.size))
    const sameSize = unmatched.filter(({ stats }) => restoredSizes.has(stats.size))
    const rawOids = await hashFiles([...sameSize, ...restored], ['--no-filters'])
    const restoredRawOids = new Set(restored.flatMap((file) => rawOids.get(file) ?? []))
    for (const file of sameSize) {
      if (restoredRawOids.has(rawOids.get(file) ?? '')) {
        copies.add(file)
      }
    }
    return copies
  }

  return async (files) => {
    const unknown = files.filter((file) => !found.has(file))
    const older = (await statFiles(unknown, pathPrefix)).filter(({ stats }) =>
      existedBefore(stats, capturedAtMs, wslDistro)
    )
    const copies = await findRestoredCopies(older)
    for (const entry of older) {
      if (!copies.has(entry)) {
        found.add(entry.file)
      }
    }
    return new Set(files.filter((file) => found.has(file)))
  }
}
