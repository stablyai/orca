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
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'

const AUTOSTASH_FILES = ['rebase-merge/autostash', 'rebase-apply/autostash', 'MERGE_AUTOSTASH']

async function readAutostashCommits(
  execution: ReturnType<typeof gitReadOptionsForWorktree>
): Promise<{ commits: Set<string>; reftable: boolean; complete: boolean }> {
  const { cwd, signal } = execution
  const root = resolveWorktreeHostPath(cwd, execution) ?? cwd
  const dotGit = join(root, '.git')
  const entry = await lstatBigInt(dotGit)
  signal?.throwIfAborted()
  const marker = await readCheckoutMarkerFile(dotGit, entry)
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
    if (ref.kind === 'unresolved') {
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
    ...gitReadOptionsForWorktree(worktreePath, options),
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
      // The merge pointer is a root ref instead of a loose file.
      const ref = await tryReadOrFallback(
        () =>
          gitExecFileAsync(
            ['for-each-ref', '--include-root-refs', '--format=%(objectname)', 'MERGE_AUTOSTASH'],
            execution
          ),
        options.signal,
        null
      )
      if (!ref) {
        complete = false
      } else if (ref.stdout.trim()) {
        commits.add(ref.stdout.trim())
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

async function listStashedPaths(
  execution: ReturnType<typeof gitReadOptionsForWorktree> & {
    observeQueueWait: (ms: number) => void
    timeoutForAttempt: () => number
  },
  commit: string,
  paths: Set<string>,
  limit: number
): Promise<boolean> {
  let carry = ''
  let listed = false
  // -m compares with both HEAD and the index, including edits staged then undone on disk.
  const result = await gitStreamStdout(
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
    {
      ...execution,
      onStdout: (chunk) => {
        const records = (carry + chunk).split('\0')
        carry = records.pop() ?? ''
        for (const path of records) {
          listed = true
          paths.add(path)
          if (paths.size >= limit) {
            return true
          }
        }
        return false
      }
    }
  )
  return listed && !result.stoppedEarly && !carry
}
