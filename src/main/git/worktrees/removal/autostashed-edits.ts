import { realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath
} from '#shared/git/metadata/git-metadata-path'
import {
  COMMIT_ID_PATTERN,
  readAdminRefFile,
  tryReadOrFallback,
  UNRESOLVED_HEAD_REF
} from '#shared/git/worktrees/git-worktree-ref-reader'
import { lstatBigInt } from '../../../filesystem/asar-transparent-fs'
import { readCheckoutMarkerFile } from '../../../filesystem/checkout-marker-file'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { DEFAULT_GIT_MAX_BUFFER } from '../../command-runner/git-exec-options'
import { isMissingShowRef } from '../../command-runner/host-routing/git-command-resolution'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'

export const REBASE_AUTOSTASH_FILES = ['rebase-merge/autostash', 'rebase-apply/autostash']
export const MERGE_AUTOSTASH_FILE = 'MERGE_AUTOSTASH'
const AUTOSTASH_FILES = [...REBASE_AUTOSTASH_FILES, MERGE_AUTOSTASH_FILE]

async function readAutostashCommits(
  execution: ReturnType<typeof gitReadOptionsForWorktree>
): Promise<{ commits: Set<string>; reftable: boolean; complete: boolean }> {
  const { cwd, signal } = execution
  const root = resolveWorktreeHostPath(cwd, execution) ?? cwd
  const dotGit = join(root, '.git')
  const entry = await lstatBigInt(dotGit)
  signal?.throwIfAborted()
  const marker = await readCheckoutMarkerFile(dotGit, entry, signal)
  signal?.throwIfAborted()
  // A relative gitdir points from the physical checkout, even when opened through a symlink.
  const base = marker.kind === 'file' && !isAbsolute(marker.gitdir) ? await realpath(root) : root
  const gitDir =
    marker.kind === 'file' ? resolveGitMetadataPath(base, marker.gitdir, execution) : dotGit
  if (!gitDir || marker.kind === 'changed') {
    throw new Error('Cannot verify the Git marker')
  }
  const head = await readAdminRefFile(join(gitDir, 'HEAD'), signal)
  if (head.kind !== 'value') {
    throw new Error('Cannot locate the worktree Git directory')
  }

  const commits = new Set<string>()
  let complete = true
  for (const file of AUTOSTASH_FILES) {
    const ref = await tryReadOrFallback(
      () => readAdminRefFile(join(gitDir, file), signal),
      signal,
      { kind: 'unresolved' } as const
    )
    if (ref.kind === 'unresolved' || (ref.kind === 'missing' && ref.directory)) {
      complete = false
    } else if (ref.kind === 'value') {
      commits.add(ref.value)
    }
  }
  return { commits, complete, reftable: head.value === UNRESOLVED_HEAD_REF }
}

/** Removing the worktree deletes the only reference to edits Git set aside during a rebase or merge. */
export async function listAutostashedEdits(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  deadlineMs: number,
  limit: number
): Promise<{ paths: Set<string>; complete: boolean }> {
  let expiresAt = performance.now() + deadlineMs
  const execution = {
    // Git's own timeout starts after admission. Exclude that same wait from the shared budget.
    observeQueueWait: (ms: number) => {
      expiresAt += ms
    },
    timeoutForAttempt: () => {
      const remaining = Math.ceil(expiresAt - performance.now())
      if (remaining <= 0) {
        throw new GitCommandTimeoutError(deadlineMs)
      }
      return remaining
    },
    ...routeLocalGitOptions(gitReadOptionsForWorktree(worktreePath, options)),
    admissionTier: options.admissionTier ?? 'background'
  } as const
  const paths = new Set<string>()
  try {
    const signal = abortSignalWithTimeout(options.signal, deadlineMs)
    const markers = await waitForPromiseWithSignal(
      readAutostashCommits({ ...execution, signal }),
      signal
    )
    const { commits, reftable } = markers
    let complete = markers.complete
    if (reftable) {
      execution.timeoutForAttempt()
      const ref = await tryReadOrFallback(() => readMergeAutostash(execution), options.signal, null)
      if (ref === null) {
        complete = false
      } else if (ref !== undefined) {
        commits.add(ref)
      }
    }
    for (const commit of commits) {
      if (!COMMIT_ID_PATTERN.test(commit)) {
        complete = false
        continue
      }
      if (performance.now() >= expiresAt || paths.size >= limit) {
        return { paths, complete: false }
      }
      const listed = await tryReadOrFallback(
        () => listStashedPaths(execution, commit, paths, limit),
        options.signal,
        false
      )
      if (!listed) {
        complete = false
      }
    }
    return { paths, complete }
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    return { paths, complete: false }
  }
}

type StashExecution = ReturnType<typeof gitReadOptionsForWorktree> & {
  observeQueueWait: (ms: number) => void
  timeoutForAttempt: () => number
}

// The root ref can outlive MERGE_HEAD. Listing root refs walks every branch in a reftable.
export async function readMergeAutostash(
  execution: Parameters<typeof gitExecFileAsync>[1]
): Promise<string | undefined> {
  try {
    await gitExecFileAsync(['show-ref', '--exists', 'MERGE_AUTOSTASH'], execution)
  } catch (error) {
    if (isMissingShowRef(error)) {
      return undefined
    }
    throw error
  }
  const ref = await gitExecFileAsync(
    ['show-ref', '--verify', '--hash', 'MERGE_AUTOSTASH'],
    execution
  )
  return ref.stdout.trim()
}

async function listStashedPaths(
  execution: StashExecution,
  commit: string,
  paths: Set<string>,
  limit: number
): Promise<boolean> {
  // Buffered Git reads isolate WSL login output. -m includes staged edits undone on disk.
  const { stdout } = await gitExecFileAsync(
    [
      'diff-tree',
      '-m',
      '-r',
      '-z',
      '--name-only',
      '--no-renames',
      '--no-commit-id',
      '--ignore-submodules=none',
      commit,
      '--'
    ],
    { ...execution, maxBuffer: DEFAULT_GIT_MAX_BUFFER }
  )
  // Each path can appear once per parent (HEAD and index).
  const records = stdout.split('\0', limit * 2 + 1)
  const end = records.pop()
  for (const path of records) {
    if (!path) {
      return false
    }
    paths.add(path)
    if (paths.size >= limit) {
      return false
    }
  }
  return records.length > 0 && end === ''
}
