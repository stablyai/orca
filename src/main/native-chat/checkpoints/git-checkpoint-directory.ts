import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { loadWindowsSecurityAsync } from '../../../shared/secure-storage/windows-security-addon'
import { findEnclosingGitDir } from '../../git/source-control/resolve-git-dir'
import { resolveWorktreeCowHelperPath } from '../../git/worktrees/creation/worktree-cow-clone-helper'
import { statIfPresent } from './git-checkpoint-attributes-guard'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import {
  canSafelyOverwriteForRollback,
  copyFileNoFollow,
  type RollbackCandidateEntry
} from './git-checkpoint-file-identity'
import { isHostPathContainedIn } from './git-checkpoint-path-containment'
import { resolveCheckpointCommit } from './git-checkpoint-repo-probe'
import { scopedSubmodules } from './git-checkpoint-restore-inspect'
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
    const file = join(dir, name)
    await writeFile(file, JSON.stringify(entries), {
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

export function createRollbackLinkCheck() {
  const checked = new Set<bigint>()
  return async (hostPath: string, device: bigint) => {
    if (device !== 0n && checked.has(device)) {
      return
    }
    // The Git backup and the restored files may be on different volumes.
    const probe = await createBackupDirectory(dirname(hostPath), 'probe')
    try {
      const file = join(probe.dir, 'file')
      await writeFile(file, '', { flag: 'wx', mode: 0o600 })
      await link(file, join(probe.dir, 'check'))
      checked.add(device)
    } finally {
      await probe.cleanup()
    }
  }
}

export async function exclusiveCheckpointMove() {
  if (process.platform === 'win32') {
    const loaded = await loadWindowsSecurityAsync()
    if ('error' in loaded) {
      throw new Error(loaded.error)
    }
    return loaded.addon.moveFileExclusive
  }
  const helper = await resolveWorktreeCowHelperPath()
  if (!helper) {
    throw new Error('Exclusive directory move is unavailable on this host.')
  }
  return async (from: string, to: string) => {
    const result = await runProcess({
      program: helper,
      args: ['rename-exclusive', from, to],
      timeoutMs: 5_000
    })
    if (result.code !== 0) {
      throw new Error(`Cannot move directory without replacing the destination: ${to}`)
    }
  }
}

export async function restoreMovedPath(
  entry: RollbackCandidateEntry & { backupPath: string },
  verifyTarget: () => Promise<void>
) {
  const { backupPath, hostPath } = entry
  const info = await lstat(backupPath)
  if (process.platform === 'win32' || info.isDirectory()) {
    const move = await exclusiveCheckpointMove()
    await verifyTarget()
    return move(backupPath, hostPath)
  }
  await (info.isSymbolicLink()
    ? symlink(await readlink(backupPath, { encoding: 'buffer' }), hostPath)
    : link(backupPath, hostPath))
  await rm(backupPath).catch(logCleanupFailure)
}

/** Stage on the destination volume. A hard link publishes all bytes or refuses a late arrival. */
export async function restoreBackupFile(
  entry: RollbackCandidateEntry & { backupPath: string; mode: number },
  verifyTarget: () => Promise<void>
) {
  const stage = await createBackupDirectory(dirname(entry.hostPath), 'stage')
  const file = join(stage.dir, 'file')
  let published = false
  const cleanup = () => stage.cleanup().catch(logCleanupFailure)
  try {
    await copyFileNoFollow(entry.backupPath, file, async (handle) => {
      await handle.chmod(entry.mode)
      await handle.sync()
      await link(file, join(stage.dir, 'check'))
      await verifyTarget()
      if ((await canSafelyOverwriteForRollback(entry)) !== 'overwrite') {
        throw new Error(`Rollback target changed while preparing the file: ${entry.hostPath}`)
      }
      await verifyTarget()
      await rm(entry.hostPath, { recursive: !!entry.blockingAncestor, force: true })
      await stage.verify()
      await verifyTarget()
      await link(file, entry.hostPath)
      published = true
      await cleanup()
      // Windows cleanup can make a read-only hard link writable.
      await handle.chmod(entry.mode)
    })
  } finally {
    if (!published) {
      await cleanup()
    }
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
  const [physical, found, folder] = await Promise.all([
    realpath(cwd),
    findEnclosingGitDir(cwd),
    stableDirectory(cwd)
  ])
  if (physical !== cwd) {
    throw new Error('Cannot verify the chat folder for file rewind.')
  }
  const expected = savedRoot ?? found?.worktreeRoot
  const info = expected && (await statIfPresent(join(expected, '.git')))
  const marker = info ? `${folderIdentity(info)}:${info.isFile() ? info.mtimeNs : ''}` : null
  // A missing submodule marker makes Git discover the enclosing checkout instead.
  const repo =
    savedRoot &&
    marker === null &&
    found &&
    found.worktreeRoot !== savedRoot &&
    isHostPathContainedIn(found.worktreeRoot, savedRoot)
      ? null
      : found
  const worktreeRoot = repo?.worktreeRoot ?? savedRoot
  const root = worktreeRoot && worktreeRoot !== cwd ? await stableDirectory(worktreeRoot) : folder
  const gitIdentity = async (dir: string) => {
    const resolved = await realpath(dir).catch(() => null)
    return resolved && stableDirectory(resolved)
  }
  const git = repo && (await gitIdentity(repo.gitDir))
  const common = repo && repo.commonDir !== repo.gitDir ? await gitIdentity(repo.commonDir) : git
  return { worktreeRoot, marker, common, identity: [folder, root, git, common] }
}

async function checkpointBinding(target: CheckpointGitTarget, modules?: readonly string[]) {
  const root = await checkoutIdentity(target.cwd)
  const { worktreeRoot } = root
  const folders = new Map([[target.cwd, root]])
  // Linked worktrees in one repository would overwrite each other's checkpoint ref.
  const repositories = new Set([root.common])
  modules ??= await scopedSubmodules(target)
  for (const cwd of modules.toSorted()) {
    target.signal?.throwIfAborted()
    const child = await checkoutIdentity(cwd)
    if (child.worktreeRoot !== cwd || repositories.has(child.common)) {
      throw new Error('Cannot verify the submodule checkout for file rewind.')
    }
    repositories.add(child.common)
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
        (current.marker !== previous.marker &&
          !(phase === 'rollback' && current.marker === null)) ||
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
