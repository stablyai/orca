import { gitStreamStdout } from '../../../git/command-runner/git-stream-stdout'
import {
  buildCheckpointEnv,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { forEachFile } from './git-checkpoint-file-slices'
import type { SeededRestoreContext } from './git-checkpoint-restore-context'

export type CheckpointBlobs = {
  oids: ReadonlySet<string>
  /** By path from the top level. */
  oidByPath: ReadonlyMap<string, string>
  /** Every folder with an entry, from the top level and ending in a slash. */
  folders: ReadonlySet<string>
}

async function listCheckpointBlobs(
  target: CheckpointGitTarget,
  commitOid: string
): Promise<CheckpointBlobs> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const oids = new Set<string>()
  const oidByPath = new Map<string, string>()
  const folders = new Set<string>()
  const records: string[] = []
  let rest = ''
  await gitStreamStdout(['ls-tree', '-r', '-z', '--full-name', commitOid, '--', '.'], {
    cwd: target.cwd,
    ...(wslDistro ? { wslDistro } : {}),
    ...(target.signal ? { signal: target.signal } : {}),
    ...(target.timeoutMs !== undefined ? { timeoutMs: target.timeoutMs } : {}),
    env: buildCheckpointEnv(),
    admissionTier: 'interactive',
    maxBuffer: Number.POSITIVE_INFINITY,
    onStdout: (chunk) => {
      const chunkRecords = `${rest}${chunk}`.split('\0')
      rest = chunkRecords.pop() ?? ''
      for (const record of chunkRecords) {
        records.push(record)
      }
    }
  })
  await forEachFile(records, (record) => {
    const tab = record.indexOf('\t')
    const [, type, oid] = record.slice(0, tab).split(' ')
    const relPath = record.slice(tab + 1)
    if (type === 'blob' && oid) {
      oids.add(oid)
      oidByPath.set(relPath, oid)
    }
    let slash = relPath.lastIndexOf('/')
    while (slash > 0 && !folders.has(relPath.slice(0, slash + 1))) {
      folders.add(relPath.slice(0, slash + 1))
      slash = relPath.lastIndexOf('/', slash - 1)
    }
  })
  return { oids, oidByPath, folders }
}

/** Reads, at most once, what the checkpoint holds for the workspace folder: all that a restore writes back. */
export function createCheckpointBlobsReader(
  target: CheckpointGitTarget,
  commitOid: string
): () => Promise<CheckpointBlobs> {
  let blobs: Promise<CheckpointBlobs> | undefined
  return () => (blobs ??= listCheckpointBlobs(target, commitOid))
}

/**
 * Writes files of the checkpoint the way a checkout would, but to a scratch folder, which it returns:
 * null when they are too large. `git cat-file --batch --filters` reports the unfiltered sizes, so its
 * output cannot be split into files.
 */
export async function checkOutCheckpointFiles(input: {
  ctx: SeededRestoreContext
  gitArgs: readonly string[]
  paths: readonly string[]
  maxBytes: number
}): Promise<string | null> {
  const { topTarget, scratchEnv, scratch, readCheckpointBlobs } = input.ctx
  const { oidByPath } = await readCheckpointBlobs()
  const oids = input.paths.flatMap((relPath) => oidByPath.get(relPath) ?? [])
  const listed = await runCheckpointGit(topTarget, ['cat-file', '--batch-check=%(objectsize)'], {
    stdin: `${oids.join('\n')}\n`,
    maxBuffer: Math.max(oids.length * 80, 65_536)
  })
  const bytes = listed.stdout.split('\n').reduce((total, size) => total + Number(size), 0)
  if (!(bytes <= input.maxBytes)) {
    return null
  }
  await runCheckpointGit(
    topTarget,
    [
      ...input.gitArgs,
      'checkout-index',
      '-f',
      '-q',
      `--prefix=${scratch.checkoutDir}/`,
      '-z',
      '--stdin'
    ],
    { env: scratchEnv, stdin: `${input.paths.join('\0')}\0` }
  )
  return scratch.checkoutDir
}
