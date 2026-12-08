import { createHash } from 'node:crypto'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { gitExecFileAsync } from '../../../../git/command-runner/git-exec-file'
import { extractExecError } from '../../../../git/command-runner/process-capture/exec-error'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlySessionPolicyStatus,
  WorkerReadOnlyVerification
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'
import { fingerprintDirtyEntries } from './worker-readonly-entry-fingerprint'
import { compareReadOnlyGitSnapshots } from './worker-readonly-git-snapshot'
import {
  isTrackedDirtyPorcelainStatus,
  parseGitDiffRawStagedHashes,
  parseGitPorcelainEntries
} from './worker-readonly-porcelain'

const GIT_SNAPSHOT_TIMEOUT_MS = 15_000
const NOT_A_GIT_REPOSITORY = /not a git repository/i

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

type GitSnapshotExec = (
  args: string[],
  options: { cwd: string; timeout?: number }
) => Promise<{ stdout: string; stderr: string }>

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
  } catch (error) {
    // Only Git's own answer proves a folder; a timeout or a missing git binary proves nothing.
    if (!NOT_A_GIT_REPOSITORY.test(extractExecError(error).stderr)) {
      throw error
    }
  }
  if (!insideWorkTree) {
    return { kind: 'non-git' }
  }

  let repoRoot = cwd
  try {
    const top = await exec(['--no-optional-locks', 'rev-parse', '--show-toplevel'], {
      cwd,
      timeout: GIT_SNAPSHOT_TIMEOUT_MS
    })
    if (top.stdout.trim()) {
      repoRoot = top.stdout.trim()
    }
  } catch {
    repoRoot = cwd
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

  let headRef: string | null = null
  try {
    const ref = await exec(['--no-optional-locks', 'symbolic-ref', '-q', 'HEAD'], {
      cwd,
      timeout: GIT_SNAPSHOT_TIMEOUT_MS
    })
    headRef = ref.stdout.trim() || null
  } catch {
    headRef = null
  }

  if (options.sharedWorktree) {
    return {
      kind: 'git',
      head,
      headRef,
      porcelain: '',
      diffHash: null,
      sharedWorktree: true
    }
  }

  const statusResult = await exec(
    ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall'],
    { cwd, timeout: GIT_SNAPSHOT_TIMEOUT_MS }
  )
  const porcelain = statusResult.stdout
  const entries = parseGitPorcelainEntries(porcelain)

  let diffHash: string | null = null
  let stagedFileHashes: Record<string, string> | undefined
  let dirtyFileHashes: Record<string, string> | undefined
  if (entries.size > 0) {
    const hasTrackedDirty = [...entries.values()].some((entry) =>
      isTrackedDirtyPorcelainStatus(entry.status)
    )
    if (hasTrackedDirty) {
      // Use `--no-relative --raw -z` from `repoRoot` so `diff.relative=true` and >10 MiB diffs never break keys or maxBuffer.
      const [worktreeRaw, stagedRaw] = await Promise.all([
        exec(['--no-optional-locks', 'diff', '--no-relative', '--no-abbrev', '--raw', '-z'], {
          cwd: repoRoot,
          timeout: GIT_SNAPSHOT_TIMEOUT_MS
        }).catch(() => ({ stdout: '', stderr: '' })),
        exec(
          [
            '--no-optional-locks',
            'diff',
            '--cached',
            '--no-relative',
            '--no-abbrev',
            '--raw',
            '-z'
          ],
          {
            cwd: repoRoot,
            timeout: GIT_SNAPSHOT_TIMEOUT_MS
          }
        ).catch(() => ({ stdout: '', stderr: '' }))
      ])
      if (stagedRaw.stdout || worktreeRaw.stdout) {
        diffHash = sha256Text(`${stagedRaw.stdout}\0${worktreeRaw.stdout}`)
      }
      stagedFileHashes = parseGitDiffRawStagedHashes(stagedRaw.stdout)
    }
    dirtyFileHashes = await fingerprintDirtyEntries(repoRoot, entries, async (args, gitCwd) => {
      const result = await exec(args, { cwd: gitCwd, timeout: GIT_SNAPSHOT_TIMEOUT_MS })
      return result.stdout
    })
  }

  return {
    kind: 'git',
    head,
    headRef,
    porcelain,
    diffHash,
    sharedWorktree: false,
    ...(dirtyFileHashes ? { dirtyFileHashes } : {}),
    ...(stagedFileHashes ? { stagedFileHashes } : {})
  }
}

export type WorktreePathRuntime = Partial<
  Pick<OrcaRuntimeService, 'showManagedTerminalWorkspace' | 'resolveRuntimeFileTarget'>
>

type WorktreeSnapshotTarget =
  | { kind: 'local'; path: string }
  | { kind: 'remote-host'; hostId: string }
  | { kind: 'missing' }

async function resolveWorktreeSnapshotTarget(
  runtime: WorktreePathRuntime,
  worktreeId: string
): Promise<WorktreeSnapshotTarget> {
  const managed = await runtime.showManagedTerminalWorkspace?.(`id:${worktreeId}`).catch(() => null)
  if (managed && typeof managed.path === 'string' && managed.path.length > 0) {
    if (typeof managed.hostId === 'string' && managed.hostId !== LOCAL_EXECUTION_HOST_ID) {
      return { kind: 'remote-host', hostId: managed.hostId }
    }
    return { kind: 'local', path: managed.path }
  }
  const target = await runtime.resolveRuntimeFileTarget?.(`id:${worktreeId}`).catch(() => null)
  if (target && typeof target.worktree?.path === 'string' && target.worktree.path.length > 0) {
    if (
      typeof target.executionHostId === 'string' &&
      target.executionHostId !== LOCAL_EXECUTION_HOST_ID
    ) {
      return { kind: 'remote-host', hostId: target.executionHostId }
    }
    return { kind: 'local', path: target.worktree.path }
  }
  return { kind: 'missing' }
}

/** Capture baseline for a workspace id; distinguishes remote SSH hosts from non-Git local folders. */
export async function captureWorktreeReadOnlyBaseline(
  runtime: WorktreePathRuntime,
  worktreeId: string,
  sharedWorktree: boolean
): Promise<WorkerReadOnlyBaseline> {
  const target = await resolveWorktreeSnapshotTarget(runtime, worktreeId)
  if (target.kind === 'remote-host') {
    return { kind: 'remote-host', hostId: target.hostId }
  }
  if (target.kind === 'missing') {
    return { kind: 'non-git' }
  }
  try {
    return await captureReadOnlyGitSnapshot(target.path, { sharedWorktree })
  } catch (error) {
    // Git's own complaint when it gave one, else the failure, as one short line.
    const text =
      extractExecError(error).stderr.trim() ||
      (error instanceof Error ? error.message : String(error))
    return { kind: 'unavailable', reason: text.split('\n')[0].slice(0, 200) }
  }
}

/** Run Layer 2 verification asynchronously on `worker_done` before committing settlement. */
export async function verifyWorktreeReadOnlyOnDone(args: {
  runtime: WorktreePathRuntime
  worktreeId: string | null | undefined
  baseline: WorkerReadOnlyBaseline | null
  sessionPolicy: WorkerReadOnlySessionPolicyStatus
  sharedAtDone?: boolean
  isSharedAfterCapture?: () => boolean
}): Promise<WorkerReadOnlyVerification> {
  const { runtime, worktreeId, sessionPolicy, sharedAtDone, isSharedAfterCapture } = args
  const baseline =
    sharedAtDone && args.baseline?.kind === 'git'
      ? { ...args.baseline, sharedWorktree: true }
      : args.baseline
  if (
    !baseline ||
    baseline.kind === 'non-git' ||
    baseline.kind === 'remote-host' ||
    baseline.kind === 'unavailable' ||
    baseline.sharedWorktree
  ) {
    return compareReadOnlyGitSnapshots({ baseline, current: null, sessionPolicy })
  }
  const target = worktreeId
    ? await resolveWorktreeSnapshotTarget(runtime, worktreeId)
    : ({ kind: 'missing' } as const)
  if (target.kind !== 'local') {
    return compareReadOnlyGitSnapshots({ baseline, current: null, sessionPolicy })
  }
  try {
    const current = await captureReadOnlyGitSnapshot(target.path, { sharedWorktree: false })
    if (isSharedAfterCapture?.()) {
      return compareReadOnlyGitSnapshots({
        baseline: { ...baseline, sharedWorktree: true },
        current: null,
        sessionPolicy
      })
    }
    return compareReadOnlyGitSnapshots({ baseline, current, sessionPolicy })
  } catch {
    return compareReadOnlyGitSnapshots({ baseline, current: null, sessionPolicy })
  }
}
