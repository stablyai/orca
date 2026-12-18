import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { findEnclosingGitDir } from '../../git/source-control/resolve-git-dir'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import type { RollbackCandidateEntry } from './git-checkpoint-file-identity'
import { resolveCheckpointCommit } from './git-checkpoint-repo-probe'

export type BackupDirectoryCheck = (phase: 'move' | 'rollback') => Promise<void>

function folderIdentity(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`
}

/** Leave the original paths and modes beside retained bytes. Never replay paths from disk. */
export async function writeRecoveryMap(
  dir: string,
  original: BigIntStats,
  pending: RollbackCandidateEntry[]
) {
  const current = await lstat(dir, { bigint: true })
  if (!current.isDirectory() || folderIdentity(current) !== folderIdentity(original)) {
    throw new Error('The rewind backup directory changed.')
  }
  await writeFile(join(dir, 'recovery.json'), JSON.stringify(pending), { flag: 'wx', mode: 0o600 })
}

// Git refs are shared across linked checkouts. Persist the local folder identity in the ref name.
async function checkpointBinding(cwd: string) {
  const [folder, repo, info] = await Promise.all([
    realpath(cwd),
    findEnclosingGitDir(cwd),
    lstat(cwd, { bigint: true })
  ])
  if (folder !== cwd || !info.isDirectory()) {
    throw new Error('Cannot verify the chat folder for file rewind.')
  }
  const key = folderIdentity(info)
  if (!repo) {
    return { suffix: null, key }
  }
  const identity = [
    cwd,
    repo.worktreeRoot,
    await realpath(repo.gitDir),
    await realpath(repo.commonDir),
    key
  ]
  const hash = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 24)
  return { suffix: `-dir-${hash}`, key }
}

export async function checkpointDirectorySuffix(cwd: string): Promise<string> {
  const { suffix } = await checkpointBinding(cwd)
  if (!suffix) {
    throw new Error('Cannot verify the checkout for file rewind.')
  }
  return suffix
}

export async function verifyCheckpointDirectory(
  cwd: string,
  ref: string,
  context?: { topLevel: string; cwdPrefix: string }
): Promise<BackupDirectoryCheck | undefined> {
  const suffix = ref.match(/-dir-[a-f0-9]{24}$/)?.[0]
  if (!suffix) {
    return
  }
  const binding = await checkpointBinding(cwd)
  if (
    (context && resolve(context.topLevel, context.cwdPrefix) !== cwd) ||
    binding.suffix !== suffix
  ) {
    throw new Error('The chat folder or checkout changed after capture.')
  }
  // Restoring owned bytes must still work if Git metadata goes offline mid-restore.
  return async (phase) => {
    const current = await checkpointBinding(cwd)
    if (phase === 'rollback' && current.suffix === null && current.key === binding.key) {
      return
    }
    if (current.suffix !== suffix) {
      throw new Error('The chat folder or checkout changed during file rewind.')
    }
  }
}

export async function verifiedCheckpoint(target: CheckpointGitTarget, ref: string) {
  const verifyDirectory = await verifyCheckpointDirectory(target.cwd, ref)
  return (await resolveCheckpointCommit(target, ref)) === null ? null : { verifyDirectory }
}

export async function hasGitCheckpointRef(
  target: CheckpointGitTarget,
  checkpointRef: string
): Promise<boolean> {
  return (await verifiedCheckpoint(target, checkpointRef)) !== null
}
