import { createHash } from 'node:crypto'
import { lstat, readFile, readlink } from 'node:fs/promises'
import path from 'node:path'
import { gitExecFileAsync } from '../../../../git/command-runner/git-exec-file'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlySessionPolicyStatus,
  WorkerReadOnlyVerification
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'
import {
  compareReadOnlyGitSnapshots,
  isDeletedPorcelainStatus,
  isTrackedDirtyPorcelainStatus,
  parseGitPorcelainV1
} from './worker-readonly-git-snapshot'

const MAX_DIRTY_FILE_HASHES = 200
const MAX_DIRTY_FILE_BYTES = 1_048_576
const GIT_SNAPSHOT_TIMEOUT_MS = 15_000

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

type GitSnapshotExec = (
  args: string[],
  options: { cwd: string; timeout?: number }
) => Promise<{ stdout: string; stderr: string }>

async function hashDirtyEntries(
  cwd: string,
  entries: Map<string, string>
): Promise<Record<string, string> | undefined> {
  if (entries.size === 0 || entries.size > MAX_DIRTY_FILE_HASHES) {
    return undefined
  }
  const hashes: Record<string, string> = {}
  for (const [relPath, status] of entries) {
    if (isDeletedPorcelainStatus(status)) {
      continue
    }
    const fullPath = path.join(cwd, relPath)
    try {
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        hashes[relPath] = `symlink:${sha256Text(await readlink(fullPath))}`
      } else if (info.isFile() && info.size <= MAX_DIRTY_FILE_BYTES) {
        const content = await readFile(fullPath)
        hashes[relPath] = createHash('sha256').update(content).digest('hex')
      }
    } catch {
      // File may have vanished or be unreadable; git status and diffHash still cover tracked changes.
    }
  }
  return Object.keys(hashes).length > 0 ? hashes : undefined
}

/** Capture an async Git (or non-Git) snapshot of `cwd`. Never takes Git optional locks. */
export async function captureReadOnlyGitSnapshot(
  cwd: string,
  options: {
    sharedWorktree: boolean
    gitExec?: GitSnapshotExec
  }
): Promise<WorkerReadOnlyBaseline> {
  const exec: GitSnapshotExec =
    options.gitExec ??
    ((args, opts) => gitExecFileAsync(args, { cwd: opts.cwd, timeout: opts.timeout }))

  let insideWorkTree = false
  try {
    const check = await exec(['--no-optional-locks', 'rev-parse', '--is-inside-work-tree'], {
      cwd,
      timeout: GIT_SNAPSHOT_TIMEOUT_MS
    })
    insideWorkTree = check.stdout.trim() === 'true'
  } catch {
    insideWorkTree = false
  }
  if (!insideWorkTree) {
    return { kind: 'non-git' }
  }

  let head: string | null = null
  try {
    const rev = await exec(['--no-optional-locks', 'rev-parse', 'HEAD'], {
      cwd,
      timeout: GIT_SNAPSHOT_TIMEOUT_MS
    })
    head = rev.stdout.trim() || null
  } catch {
    head = null
  }

  if (options.sharedWorktree) {
    return {
      kind: 'git',
      head,
      porcelain: '',
      diffHash: null,
      sharedWorktree: true
    }
  }

  const statusResult = await exec(
    ['-c', 'core.quotepath=false', '--no-optional-locks', 'status', '--porcelain=v1', '-uall'],
    { cwd, timeout: GIT_SNAPSHOT_TIMEOUT_MS }
  )
  const porcelain = statusResult.stdout
  const entries = parseGitPorcelainV1(porcelain)

  let diffHash: string | null = null
  let dirtyFileHashes: Record<string, string> | undefined
  if (entries.size > 0) {
    const hasTrackedDirty = [...entries.values()].some(isTrackedDirtyPorcelainStatus)
    if (hasTrackedDirty) {
      const [worktreeDiff, stagedDiff] = await Promise.all([
        exec(['-c', 'core.quotepath=false', '--no-optional-locks', 'diff'], {
          cwd,
          timeout: GIT_SNAPSHOT_TIMEOUT_MS
        }),
        exec(['-c', 'core.quotepath=false', '--no-optional-locks', 'diff', '--cached'], {
          cwd,
          timeout: GIT_SNAPSHOT_TIMEOUT_MS
        })
      ])
      diffHash = sha256Text(`${stagedDiff.stdout}\0${worktreeDiff.stdout}`)
    }
    dirtyFileHashes = await hashDirtyEntries(cwd, entries)
  }

  return {
    kind: 'git',
    head,
    porcelain,
    diffHash,
    sharedWorktree: false,
    ...(dirtyFileHashes ? { dirtyFileHashes } : {})
  }
}

export type WorktreePathRuntime = Partial<
  Pick<OrcaRuntimeService, 'showManagedTerminalWorkspace' | 'resolveRuntimeFileTarget'>
>

async function resolveLocalWorktreePath(
  runtime: WorktreePathRuntime,
  worktreeId: string
): Promise<string | null> {
  const managed = await runtime.showManagedTerminalWorkspace?.(`id:${worktreeId}`).catch(() => null)
  if (managed && typeof managed.path === 'string' && managed.path.length > 0) {
    if (typeof managed.hostId === 'string' && managed.hostId.startsWith('ssh:')) {
      return null
    }
    return managed.path
  }
  const target = await runtime.resolveRuntimeFileTarget?.(`id:${worktreeId}`).catch(() => null)
  if (target && typeof target.worktree?.path === 'string' && target.worktree.path.length > 0) {
    if (typeof target.executionHostId === 'string' && target.executionHostId.startsWith('ssh:')) {
      return null
    }
    return target.worktree.path
  }
  return null
}

/** Capture baseline for a workspace id; degrades cleanly to `{ kind: 'non-git' }` when not a local git repo. */
export async function captureWorktreeReadOnlyBaseline(
  runtime: WorktreePathRuntime,
  worktreeId: string,
  sharedWorktree: boolean
): Promise<WorkerReadOnlyBaseline> {
  const cwd = await resolveLocalWorktreePath(runtime, worktreeId)
  if (!cwd) {
    return { kind: 'non-git' }
  }
  try {
    return await captureReadOnlyGitSnapshot(cwd, { sharedWorktree })
  } catch {
    return { kind: 'non-git' }
  }
}

/** Run Layer 2 verification asynchronously on `worker_done` before committing settlement. */
export async function verifyWorktreeReadOnlyOnDone(args: {
  runtime: WorktreePathRuntime
  worktreeId: string | null | undefined
  baseline: WorkerReadOnlyBaseline | null
  sessionPolicy: WorkerReadOnlySessionPolicyStatus
}): Promise<WorkerReadOnlyVerification> {
  const { runtime, worktreeId, baseline, sessionPolicy } = args
  if (!baseline || baseline.kind === 'non-git' || baseline.sharedWorktree) {
    return compareReadOnlyGitSnapshots({ baseline, current: null, sessionPolicy })
  }
  const cwd = worktreeId ? await resolveLocalWorktreePath(runtime, worktreeId) : null
  if (!cwd) {
    return compareReadOnlyGitSnapshots({ baseline, current: null, sessionPolicy })
  }
  try {
    const current = await captureReadOnlyGitSnapshot(cwd, { sharedWorktree: false })
    return compareReadOnlyGitSnapshots({ baseline, current, sessionPolicy })
  } catch {
    return compareReadOnlyGitSnapshots({ baseline, current: null, sessionPolicy })
  }
}
