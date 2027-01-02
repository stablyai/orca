import { access, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { hasErrorCode } from '#shared/errors/errno-code'
import type {
  GitAbortOperationRequest,
  GitConflictOperation
} from '#shared/git/status/git-status-types'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { trackGitOperationWriters } from '../../command-runner/git-writer-lifetime'
import { runWithGitReadCacheInvalidation } from '../git-read-cache-invalidation'
import { runWithGitWorktreeOperationLock } from '#shared/git/worktrees/git-worktree-operation-lock'
import { resolveGitDir } from '../resolve-git-dir'
import {
  findLocalFileInTheWay,
  INCOMING_DIFF_ARGS,
  INCOMING_DIFF_MAX_BUFFER
} from './local-file-in-the-way'
import { UNRESOLVED_HEAD_REF } from '#shared/git/worktrees/git-worktree-ref-reader'
import {
  MERGE_AUTOSTASH_FILE,
  readMergeAutostash,
  REBASE_AUTOSTASH_FILES
} from '../../worktrees/removal/autostashed-edits'
import { assertOperationRunIdentity } from './operation-run-identity'

// HEAD detection races may yield unknown for one poll; rebase directories persist more reliably than REBASE_HEAD.
export async function detectConflictOperation(
  worktreePath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<GitConflictOperation> {
  const operation = await readOperationInProgress(worktreePath, options)
  return operation === null || operation === 'git am' ? 'unknown' : operation
}

// Git's sequencer_get_last_command (sequencer.c): the todo's first command names the sequence.
const SEQUENCER_TODO_COMMAND = /^[ \t\r\n]*(pick|p|revert)[ \t]/

/** The paused operation that Orca must not move HEAD under, or null when none is paused. */
export async function readOperationInProgress(
  worktreePath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<Exclude<GitConflictOperation, 'unknown'> | 'git am' | null> {
  return readOperationInGitDir(await resolveGitDir(worktreePath, options))
}

/** `throw`: fail where a marker can't be read, instead of taking it for absent. */
export async function readOperationInGitDir(
  gitDir: string,
  onUnreadable: 'ignore' | 'throw' = 'ignore'
): ReturnType<typeof readOperationInProgress> {
  const ifAbsent = <T>(value: T) => {
    return (error: unknown): T => {
      if (onUnreadable === 'throw' && !isDefinitiveAbsence(error)) {
        throw error
      }
      return value
    }
  }
  const isPresent = (target: string): Promise<boolean> =>
    access(target).then(() => true, ifAbsent(false))
  const mergeHead = path.join(gitDir, 'MERGE_HEAD')
  const cherryPickHead = path.join(gitDir, 'CHERRY_PICK_HEAD')
  const revertHead = path.join(gitDir, 'REVERT_HEAD')
  const rebaseMergeDir = path.join(gitDir, 'rebase-merge')
  const rebaseApplyDir = path.join(gitDir, 'rebase-apply')

  // Probe concurrently without blocking main: each WSL/UNC path can cost a 9p round trip.
  const [
    todo,
    hasMergeHead,
    hasCherryPickHead,
    hasRebaseMergeDir,
    hasRebaseApplyDir,
    hasRevertHead
  ] = await Promise.all([
    readFile(path.join(gitDir, 'sequencer', 'todo'), 'utf8').catch(ifAbsent('')),
    ...[mergeHead, cherryPickHead, rebaseMergeDir, rebaseApplyDir, revertHead].map(isPresent)
  ])

  if (hasMergeHead) {
    return 'merge'
  }
  if (hasRebaseMergeDir) {
    return 'rebase'
  }
  if (hasRebaseApplyDir) {
    // git am shares rebase-apply with apply-backend rebases and marks itself with `applying`.
    return (await isPresent(path.join(rebaseApplyDir, 'applying'))) ? 'git am' : 'rebase'
  }
  if (hasCherryPickHead) {
    return 'cherry-pick'
  }
  if (hasRevertHead) {
    return 'revert'
  }
  // A sequence paused without its *_HEAD marker (git commit mid-run, a refused or empty step).
  const command = SEQUENCER_TODO_COMMAND.exec(todo)?.[1]
  if (command) {
    return command === 'revert' ? 'revert' : 'cherry-pick'
  }
  return null
}

/** False once the stopped step was committed, for example with the Commit button. */
export async function hasUncommittedSequencerStep(
  worktreePath: string,
  operation: 'cherry-pick' | 'revert',
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  const gitDir = await resolveGitDir(worktreePath, options)
  return pathExists(
    path.join(gitDir, operation === 'cherry-pick' ? 'CHERRY_PICK_HEAD' : 'REVERT_HEAD')
  )
}

/** True when Git stopped before applying the todo's first step, so --continue would drop it. */
export async function isSequencerStepUnapplied(
  worktreePath: string,
  operation: 'cherry-pick' | 'revert',
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  const [hasMarker, { expected, actual }] = await Promise.all([
    hasUncommittedSequencerStep(worktreePath, operation, options),
    readSequencerHead(worktreePath, options)
  ])
  return !hasMarker && expected === actual
}

/** Git's rollback_is_safe (sequencer.c): after a commit made by hand, --abort changes no files. */
export async function sequencerAbortKeepsHead(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  const { expected, actual } = await readSequencerHead(worktreePath, options)
  // An unreadable HEAD ('') is no proof of a hand-made commit.
  return expected !== null && actual !== '' && expected !== actual
}

/** `expected`: where the sequence last left HEAD, null if unreadable. `actual`: '' if unreadable. */
async function readSequencerHead(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<{ expected: string | null; actual: string }> {
  const gitDir = await resolveGitDir(worktreePath, options)
  const [expected, actual] = await Promise.all([
    readFile(path.join(gitDir, 'sequencer', 'abort-safety'), 'utf8').then(
      (content) => content.trim(),
      () => null
    ),
    gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', 'HEAD'],
      gitOptionsForWorktree(worktreePath, options)
    ).then(
      ({ stdout }) => stdout.trim(),
      () => ''
    )
  ])
  return { expected, actual }
}

/** Treat inaccessible paths as absent without throwing. */
export async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

/** Git's --abort puts tracked files back without asking, even over a local file that Git ignores.
 *  `startFiles` can name the commit the run started from; without one, HEAD has not moved.
 *  `autostashFiles` and `autostash` name only the edits this abort puts back. */
export async function refuseAbortOverIgnoredFile(
  execution: ReturnType<typeof gitOptionsForWorktree>,
  startFiles: readonly string[] = [],
  autostashFiles: readonly string[] = [],
  autostash?: string
): Promise<void> {
  const gitDir = await resolveGitDir(execution.cwd, execution)
  let start = 'HEAD'
  const stashes = autostash ? [autostash] : []
  for (const file of [...startFiles, ...autostashFiles]) {
    try {
      const commit = (await readFile(path.join(gitDir, file), 'utf8')).trim()
      if (startFiles.includes(file)) {
        start = commit
      } else {
        stashes.push(commit)
      }
    } catch (error) {
      // ENOTDIR would mean Git's folder was not found, not that the file is absent.
      if (!hasErrorCode(error, 'ENOENT')) {
        throw error
      }
    }
  }
  let incoming = ''
  // Abort also puts autostashed files back.
  for (const commit of [start, ...stashes]) {
    const { stdout } = await gitExecFileAsync(
      ['diff-index', '--cached', '-R', ...INCOMING_DIFF_ARGS, '--diff-filter=A', commit, '--'],
      { ...execution, maxBuffer: INCOMING_DIFF_MAX_BUFFER }
    )
    incoming += stdout
  }
  const inTheWay = await findLocalFileInTheWay(incoming, execution, { ignoredOnly: true })
  if (inTheWay !== null) {
    throw new Error(
      `Abort would overwrite an ignored file (${inTheWay}). Move or remove it, then try again.`
    )
  }
}

export async function abortMerge(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  request: GitAbortOperationRequest = {}
): Promise<void> {
  await assertOperationRunIdentity(worktreePath, 'merge', request.expectedRunIdentity, options)
  const execution = gitOptionsForWorktree(worktreePath, options)
  const head = await readFile(path.join(await resolveGitDir(worktreePath, options), 'HEAD'), 'utf8')
  // A reftable has no MERGE_AUTOSTASH file, and any Git that supports one can run this reader.
  const autostash =
    head.trim() === UNRESOLVED_HEAD_REF ? await readMergeAutostash(execution) : undefined
  await refuseAbortOverIgnoredFile(execution, [], [MERGE_AUTOSTASH_FILE], autostash)
  await runWithGitReadCacheInvalidation(() => gitExecFileAsync(['merge', '--abort'], execution))
}

export async function abortRebase(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  request: GitAbortOperationRequest = {}
): Promise<void> {
  const lifetime = trackGitOperationWriters(options, true)
  // Queued Abort runs once in this worktree after any Orca operation already holding the lane.
  await runWithGitWorktreeOperationLock(
    worktreePath,
    options.signal,
    async () => {
      // Checked inside the lane, so no Orca operation can start a new run between check and abort.
      await assertOperationRunIdentity(worktreePath, 'rebase', request.expectedRunIdentity, options)
      const execution = gitOptionsForWorktree(worktreePath, lifetime.options)
      await refuseAbortOverIgnoredFile(
        execution,
        ['rebase-merge/orig-head', 'rebase-apply/orig-head'],
        REBASE_AUTOSTASH_FILES
      )
      return runWithGitReadCacheInvalidation(() =>
        gitExecFileAsync(['rebase', '--abort'], {
          ...execution,
          terminationBarrier: 'wait-for-posix-group'
        })
      )
    },
    lifetime.waitForWriters
  )
}

// Git 2.55 reworded "Applying autostash resulted in conflicts"; match both.
export const AUTOSTASH_REAPPLY_CONFLICT =
  /Applying autostash resulted in conflicts|local changes are stashed, however applying them\s+resulted in conflicts|could not apply autostash/i

/** Git refuses to rebase over tracked changes unless rebase.autoStash is on. */
export async function readRebaseAutoStash(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['config', '--bool', '--get', '--default=false', 'rebase.autoStash'],
      gitOptionsForWorktree(worktreePath, options)
    )
    return stdout.trim() === 'true'
  } catch {
    return false
  }
}
