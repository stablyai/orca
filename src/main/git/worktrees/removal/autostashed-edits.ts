import { realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath
} from '#shared/git/metadata/git-metadata-path'
import {
  COMMIT_ID_PATTERN,
  readAdminRefFile,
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
): Promise<{ commits: Set<string>; reftable: boolean }> {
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
  for (const file of AUTOSTASH_FILES) {
    const ref = await readAdminRefFile(join(gitDir, file), signal)
    if (ref.kind === 'unresolved') {
      throw new Error('Cannot read autostash')
    }
    if (ref.kind === 'value') {
      commits.add(ref.value)
    }
  }
  return { commits, reftable: head.value === UNRESOLVED_HEAD_REF }
}

/** Removing the worktree deletes the only reference to edits Git set aside during a rebase or merge. */
export async function listAutostashedEdits(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  deadlineMs: number,
  limit: number
): Promise<{ paths: Set<string>; complete: boolean }> {
  const execution = {
    ...gitReadOptionsForWorktree(worktreePath, options),
    admissionTier: options.admissionTier ?? 'background'
  } as const
  const paths = new Set<string>()
  try {
    const start = performance.now()
    const signal = abortSignalWithTimeout(options.signal, deadlineMs)
    const { commits, reftable } = await waitForPromiseWithSignal(
      readAutostashCommits({ ...execution, signal }),
      signal
    )
    // Child deadlines start after Git admission, even if waiting for a slot outlasts the file reads.
    const timeoutMs = Math.max(1, deadlineMs - Math.floor(performance.now() - start))
    if (reftable) {
      // The merge pointer is a root ref instead of a loose file.
      const { stdout } = await gitExecFileAsync(
        ['for-each-ref', '--include-root-refs', '--format=%(objectname)', 'MERGE_AUTOSTASH'],
        { ...execution, timeout: timeoutMs }
      )
      if (stdout.trim()) {
        commits.add(stdout.trim())
      }
    }
    for (const commit of commits) {
      if (!COMMIT_ID_PATTERN.test(commit)) {
        return { paths, complete: false }
      }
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
          timeoutMs,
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
      if (!listed || result.stoppedEarly || carry) {
        return { paths, complete: false }
      }
    }
    return { paths, complete: true }
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    return { paths, complete: false }
  }
}
