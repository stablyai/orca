import { lstat } from 'node:fs/promises'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { disableLfsFilterConfigArgs } from './git-checkpoint-lfs-filters'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

const STAT_CONCURRENCY = 32
const HASH_MAX_BUFFER = 16 * 1024 * 1024
// Git's default core.bigFileThreshold: past it hashing is slow enough to stall the rewind.
const HASH_MAX_BYTES = 512 * 1024 * 1024

export type OlderFilesCheck = {
  /** When the checkpoint was taken; without it no file counts as older. */
  capturedAtMs?: number
  /** Blobs the restore writes back: a file with one of them sits in a renamed tracked folder. */
  restoredBlobOids: readonly (string | undefined)[]
  /** The repository root: `hash-object --stdin-paths` reads paths from it, not from the folder Git runs in. */
  topTarget: CheckpointGitTarget
  /** The cleaned folder's path from that root: `''` or `sub/`. */
  cwdPrefix: string
  /** Files already found to be kept, so later clean passes do not hash them again. */
  kept: Set<string>
  /** What the latest clean pass kept: files, and whole folders as `dir/`. */
  keptPaths?: string[]
}

/** `hash-object --stdin-paths` unquotes a line that starts with `"` and drops a CR at its end. */
function quoteStdinPath(path: string): string {
  return /^"|\r$/.test(path) ? `"${path.replace(/[\\"]/g, '\\$&').replaceAll('\r', '\\r')}"` : path
}

/** List the untracked `files` untouched since before the checkpoint that it does not hold, e.g. those in an ignored folder the agent renamed. */
export async function listFilesOlderThanCheckpoint(
  input: {
    target: CheckpointGitTarget
    longPaths: readonly string[]
    env: NodeJS.ProcessEnv
    wslDistro: string | undefined
    lfsFilters: readonly string[]
    olderFiles?: OlderFilesCheck
  },
  files: readonly string[]
): Promise<Set<string>> {
  const check = input.olderFiles
  const capturedAtMs = check?.capturedAtMs
  if (!check || capturedAtMs === undefined) {
    return new Set()
  }
  const kept = new Set(files.filter((file) => check.kept.has(file)))
  const older: string[] = []
  let olderBytes = 0
  await mapWithConcurrency(files, STAT_CONCURRENCY, async (file) => {
    const resolved = resolveContainedHostTarget(input.target.cwd, file, input.wslDistro)
    if (!resolved || kept.has(file)) {
      return
    }
    try {
      const stats = await lstat(resolved.hostPath)
      // Whatever the agent wrote, unpacked, cloned or renamed by itself has a newer mtime or ctime.
      if (stats.isFile() && stats.mtimeMs < capturedAtMs && stats.ctimeMs < capturedAtMs) {
        older.push(file)
        olderBytes += stats.size
      }
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw error
      }
    }
  })
  const restored = new Set(check.restoredBlobOids)
  let unrestored = older
  const hashable = olderBytes <= HASH_MAX_BYTES && !older.some((file) => file.includes('\n'))
  if (older.length > 0 && restored.size > 0 && hashable) {
    // Hash the way capture stored files, so a file in a renamed tracked folder matches its blob.
    const hashed = await runCheckpointGit(
      check.topTarget,
      [
        ...input.longPaths,
        ...disableLfsFilterConfigArgs(input.lfsFilters),
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.safecrlf=false',
        'hash-object',
        '--stdin-paths'
      ],
      {
        env: input.env,
        stdin: `${older.map((file) => quoteStdinPath(`${check.cwdPrefix}${file}`)).join('\n')}\n`,
        maxBuffer: HASH_MAX_BUFFER
      }
    ).catch(() => undefined)
    const oids = hashed?.stdout.split(/\r?\n/).filter((line) => line.length > 0) ?? []
    // Without a hash for each file, keep them all: a leftover copy is better than a lost file.
    if (oids.length === older.length) {
      unrestored = older.filter((_, index) => !restored.has(oids[index]))
    }
  }
  for (const file of unrestored) {
    check.kept.add(file)
    kept.add(file)
  }
  return kept
}
