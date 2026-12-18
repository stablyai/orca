import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { findEnclosingGitDir } from '../../git/source-control/resolve-git-dir'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import {
  canSafelyOverwriteForRollback,
  copyFileNoFollow,
  type RollbackCandidateEntry
} from './git-checkpoint-file-identity'
import { resolveCheckpointCommit } from './git-checkpoint-repo-probe'
import { listPopulatedSubmodules } from './git-checkpoint-restore-inspect'
import { preflightSubmoduleCheckpoints } from './git-checkpoint-restore-preflight'
import { CHECKPOINT_DIRECTORY_SUFFIX } from './rewind-checkpoint-schema'

export type BackupDirectoryCheck = (phase: 'move' | 'rollback', baseDir: string) => Promise<void>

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

export async function createBackupDirectory(parent: string, operationId: string) {
  const safeOp = operationId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)
  await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, `orca-rewind-backup-${safeOp}-`))
  const original = await lstat(dir, { bigint: true })
  const stable = await hasStableFolderIdentity(original)
  const verify = async () => {
    const current = await lstat(dir, { bigint: true })
    if (
      !current.isDirectory() ||
      current.dev !== original.dev ||
      current.ino !== original.ino ||
      (stable && current.birthtimeNs !== original.birthtimeNs)
    ) {
      throw new Error('The rewind backup directory changed.')
    }
  }
  let batch = 0
  // Flush the plan before each mutation. Paths in these files are for manual recovery only.
  const record = async (entries: RollbackCandidateEntry[], phase: 'plan' | 'pending') => {
    if (!entries.length) {
      return
    }
    await verify()
    const name = phase === 'pending' ? 'recovery.json' : `recovery-${++batch}.json`
    await writeFile(join(dir, name), JSON.stringify(entries), {
      flag: 'wx',
      mode: 0o600,
      flush: true
    })
  }
  const cleanup = async () => {
    await verify()
    await rm(dir, { recursive: true, force: true })
  }
  return { dir, startedAt: original.mtimeNs, verify, record, cleanup }
}

function logCleanupFailure(error: unknown) {
  console.warn('Failed to remove temporary rewind files', error)
}

export async function restoreMovedPath(backupPath: string, hostPath: string) {
  const info = await lstat(backupPath)
  if (info.isDirectory() || (process.platform === 'win32' && info.isSymbolicLink())) {
    // POSIX rename can replace an empty directory. Claim the name first.
    if (process.platform !== 'win32') {
      await mkdir(hostPath, { mode: 0o700 })
    } else if (!(await lstat(hostPath).then(() => false, isDefinitiveAbsence))) {
      throw new Error(`Rollback destination already exists: ${hostPath}`)
    }
    // Moving the original Windows reparse point keeps junctions and their permissions intact.
    await rename(backupPath, hostPath)
  } else {
    await (info.isSymbolicLink()
      ? symlink(await readlink(backupPath, { encoding: 'buffer' }), hostPath)
      : link(backupPath, hostPath))
    await rm(backupPath).catch(logCleanupFailure)
  }
}

/** Stage on the destination volume. A hard link publishes all bytes or refuses a late arrival. */
export async function restoreBackupFile(
  entry: RollbackCandidateEntry & { backupPath: string; mode: number },
  verifyTarget: () => Promise<void>
) {
  const stage = await createBackupDirectory(dirname(entry.hostPath), 'stage')
  try {
    const file = join(stage.dir, 'file')
    await copyFileNoFollow(entry.backupPath, file, entry.mode)
    // Refuse filesystems without hard links before removing the current file.
    await link(file, join(stage.dir, 'check'))
    await verifyTarget()
    if ((await canSafelyOverwriteForRollback(entry)) !== 'overwrite') {
      throw new Error(`Rollback target changed while preparing the file: ${entry.hostPath}`)
    }
    await verifyTarget()
    await rm(entry.hostPath, { recursive: true, force: true })
    await stage.verify()
    await verifyTarget()
    await link(file, entry.hostPath)
  } finally {
    await stage.cleanup().catch(logCleanupFailure)
  }
}

async function stableDirectory(dir: string) {
  const info = await lstat(dir, { bigint: true })
  if (!info.isDirectory() || !(await hasStableFolderIdentity(info))) {
    throw new Error('Cannot verify the chat folder for file rewind.')
  }
  return `${dir}\0${folderIdentity(info)}`
}

// The chat directory can survive a replacement of its enclosing checkout or Git metadata.
async function checkoutIdentity(cwd: string, savedRoot: string | null = null) {
  const [physical, repo, folder] = await Promise.all([
    realpath(cwd),
    findEnclosingGitDir(cwd),
    stableDirectory(cwd)
  ])
  if (physical !== cwd) {
    throw new Error('Cannot verify the chat folder for file rewind.')
  }
  const worktreeRoot = repo?.worktreeRoot ?? savedRoot
  const root = worktreeRoot && worktreeRoot !== cwd ? await stableDirectory(worktreeRoot) : folder
  const gitIdentity = async (dir: string) => {
    const resolved = await realpath(dir).catch(() => null)
    return resolved && stableDirectory(resolved)
  }
  const git = repo && (await gitIdentity(repo.gitDir))
  const common = repo && repo.commonDir !== repo.gitDir ? await gitIdentity(repo.commonDir) : git
  return { worktreeRoot, identity: [folder, root, git, common] }
}

async function checkpointBinding(target: CheckpointGitTarget, modules?: readonly string[]) {
  const root = await checkoutIdentity(target.cwd)
  const { worktreeRoot } = root
  const folders = new Map([[target.cwd, root]])
  if (!modules && worktreeRoot) {
    try {
      await lstat(join(worktreeRoot, '.gitmodules'))
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      modules = []
    }
    modules ??= await listPopulatedSubmodules(target)
  }
  for (const cwd of modules?.toSorted() ?? []) {
    target.signal?.throwIfAborted()
    const child = await checkoutIdentity(cwd)
    if (child.worktreeRoot !== cwd) {
      throw new Error('Cannot verify the submodule checkout for file rewind.')
    }
    folders.set(cwd, child)
  }
  const identity = [...folders.values()].flatMap((checkout) => checkout.identity)
  if (identity.includes(null)) {
    throw new Error('Cannot verify the checkout for file rewind.')
  }
  const hash = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 24)
  return { suffix: `-dir-${hash}`, folders, worktreeRoot }
}

export async function checkpointDirectorySuffix(target: CheckpointGitTarget): Promise<string> {
  return (await checkpointBinding(target)).suffix
}

export async function verifyCheckpointDirectory(
  target: CheckpointGitTarget,
  ref: string,
  modules?: readonly string[]
): Promise<BackupDirectoryCheck | undefined> {
  const suffix = ref.match(CHECKPOINT_DIRECTORY_SUFFIX)?.[0]
  if (!suffix) {
    return
  }
  const binding = await checkpointBinding(target, modules)
  if (binding.suffix !== suffix) {
    throw new Error('The chat folder or checkout changed after capture.')
  }
  // Only rollback can tolerate missing Git metadata. Every observable part must still match.
  return async (phase, baseDir) => {
    const dirs =
      baseDir === target.cwd || baseDir === binding.worktreeRoot
        ? [target.cwd]
        : [target.cwd, baseDir]
    for (const dir of dirs) {
      const previous = binding.folders.get(dir)
      if (!previous) {
        throw new Error('Directory outside the file checkpoint.')
      }
      const current = await checkoutIdentity(dir, previous.worktreeRoot)
      if (
        current.identity.some(
          (value, i) => value !== previous.identity[i] && !(phase === 'rollback' && value === null)
        )
      ) {
        throw new Error('The chat folder or checkout changed during file rewind.')
      }
    }
  }
}

export async function verifiedCheckpoint(target: CheckpointGitTarget, ref: string) {
  const commit = await resolveCheckpointCommit(target, ref)
  if (!commit) {
    return null
  }
  // The live index can omit a gitlink that still belongs to the saved tree.
  const modules = CHECKPOINT_DIRECTORY_SUFFIX.test(ref)
    ? await preflightSubmoduleCheckpoints(target, commit, ref)
    : []
  const verifyDirectory = await verifyCheckpointDirectory(
    target,
    ref,
    modules.map((sub) => sub.cwd)
  )
  return { verifyDirectory }
}

export async function hasGitCheckpointRef(
  target: CheckpointGitTarget,
  checkpointRef: string
): Promise<boolean> {
  return (
    (await waitForPromiseWithSignal(verifiedCheckpoint(target, checkpointRef), target.signal)) !==
    null
  )
}
