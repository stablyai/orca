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

export async function hasStableFolderIdentity(info: BigIntStats): Promise<boolean> {
  if (info.ino === 0n || info.birthtimeNs <= 0n) {
    return false
  }
  if (process.platform !== 'linux' || info.birthtimeNs !== info.ctimeNs) {
    return true
  }
  // A new directory can have equal timestamps. Without statx even procfs reports ctime as birth time.
  const proc = await lstat('/proc/self', { bigint: true }).catch(() => null)
  return proc?.birthtimeNs === 0n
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
  if (folder !== cwd || !info.isDirectory() || !(await hasStableFolderIdentity(info))) {
    throw new Error('Cannot verify the chat folder for file rewind.')
  }
  const gitPath = (dir: string) => realpath(dir).catch(() => null)
  const identity = [
    cwd,
    repo?.worktreeRoot ?? null,
    repo && (await gitPath(repo.gitDir)),
    repo && (await gitPath(repo.commonDir)),
    folderIdentity(info)
  ]
  if (identity.includes(null)) {
    return { suffix: null, identity }
  }
  const hash = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 24)
  return { suffix: `-dir-${hash}`, identity }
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
  // Only rollback can tolerate missing Git metadata. Every observable part must still match.
  return async (phase) => {
    const current = await checkpointBinding(cwd)
    if (
      phase === 'rollback' &&
      current.identity.every((value, i) => value === null || value === binding.identity[i])
    ) {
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
