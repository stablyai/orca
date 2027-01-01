import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import type {
  ContinueRebaseAction,
  ContinueRebaseRequest,
  ContinueRebaseResult,
  RebaseStopToken
} from '#shared/git/status/git-status-types'
import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'
import { HOST_COPY } from '#shared/host-copy/host-copy'
import { runWithGitWorktreeOperationLock } from '#shared/git/worktrees/git-worktree-operation-lock'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { trackGitOperationWriters } from '../../command-runner/git-writer-lifetime'
import { runWithGitReadCacheInvalidation } from '../git-read-cache-invalidation'
import { readRebaseIndexObservation } from './rebase-index-observation'
import { resolveGitDir } from '../resolve-git-dir'
import { readRebaseDirIdentity } from './operation-run-identity'
import { AUTOSTASH_REAPPLY_CONFLICT, detectConflictOperation } from './git-conflict-operation'
import { takeOrcaRebaseProvenance } from './orca-rebase-provenance'
import {
  hasUnstagedConflictResolutions,
  UNSTAGED_CONFLICT_RESOLUTIONS
} from './unstaged-conflict-resolutions'
import { joinGitOutput, readGitErrorOutput } from './git-command-output'
import { keepRebaseCommentLines, readKeepMessageConfig } from './prepared-commit-message'

// Git's own words for a pick the resolution left empty (apply backend; merge backend in older Git).
const EMPTY_PICK_OUTPUT = /No changes - did you forget to use 'git add'|nothing to commit/i

/**
 * `inspect` reads the current stop without changing anything. `continue` runs only when the
 * rebase is still at the stop the caller was shown, so a retry after an unknown settlement
 * cannot advance a later stop the user never saw.
 */
export async function continueRebase(
  worktreePath: string,
  action: ContinueRebaseAction = 'continue',
  options: GitRuntimeOptions & ContinueRebaseRequest = {}
): Promise<ContinueRebaseResult> {
  const { expected, ...gitOptions } = options
  const lifetime = trackGitOperationWriters(gitOptions, action === 'continue')
  return runWithGitWorktreeOperationLock(
    worktreePath,
    gitOptions.signal,
    () =>
      action === 'inspect'
        ? inspectRebaseStop(worktreePath, gitOptions)
        : runWithGitReadCacheInvalidation(() =>
            continueRebaseUnlocked(worktreePath, expected, lifetime.options)
          ),
    lifetime.waitForWriters
  )
}

async function inspectRebaseStop(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<ContinueRebaseResult> {
  if ((await detectConflictOperation(worktreePath, options)) !== 'rebase') {
    return { outcome: 'not_rebasing' }
  }
  const before = await readRebaseStopToken(worktreePath, options)
  const indexBefore = await readRebaseIndexObservation(worktreePath, options)
  const hasStagedChanges = await readHasStagedChanges(worktreePath, options)
  const indexAfter = await readRebaseIndexObservation(worktreePath, options)
  const after = await readRebaseStopToken(worktreePath, options)
  if (!indexBefore || indexBefore !== indexAfter || !sameStop(before, after)) {
    return {
      outcome: 'failed',
      message: HOST_COPY.rebaseStateChanged,
      messageCode: 'rebaseStateChanged'
    }
  }
  return {
    outcome: 'inspected',
    stop: after,
    branch: await readRebasingBranch(worktreePath, options),
    indexObservation: indexAfter,
    hasStagedChanges
  }
}

async function continueRebaseUnlocked(
  worktreePath: string,
  expected: RebaseStopToken | undefined,
  options: GitRuntimeOptions
): Promise<ContinueRebaseResult> {
  if ((await detectConflictOperation(worktreePath, options)) !== 'rebase') {
    return { outcome: 'not_rebasing' }
  }
  // Why: picks open the commit-message editor and Orca has no TTY; this keeps Git's prepared message.
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_EDITOR: 'true' }
  if (process.platform === 'win32') {
    addWslEnvKeys(env, ['GIT_EDITOR'])
  }
  const branch = await readRebasingBranch(worktreePath, options)
  // Contract: the token is re-read under the worktree lock immediately before the spawn, so no Orca
  // action can move the rebase in between. A Git process outside Orca acting inside that window is
  // out of scope: Git has no compare-and-swap on rebase state.
  const before = await readRebaseStopToken(worktreePath, options)
  if (!expected || !sameStop(expected, before)) {
    return { outcome: 'stale', stop: before, branch }
  }
  // Git itself refuses unstaged changes here, but not a kept file that Unstage left untracked.
  if (await hasUnstagedConflictResolutions(worktreePath, options)) {
    return { outcome: 'failed', message: UNSTAGED_CONFLICT_RESOLUTIONS, stop: before, branch }
  }
  const gitDir = await resolveGitDir(worktreePath, options)
  const execution = gitOptionsForWorktree(worktreePath, options)
  const restore = await keepRebaseCommentLines(gitDir)
  const config = restore ? await readKeepMessageConfig(execution) : []
  const { output, exitedCleanly } = await runRebaseContinue(execution, config, env)

  if ((await detectConflictOperation(worktreePath, options)) !== 'rebase') {
    return exitedCleanly
      ? completedRebaseResult(worktreePath, options, before, branch, output)
      : { outcome: 'failed', message: output, branch }
  }
  const stop = await readRebaseStopToken(worktreePath, options)
  const stopped = { message: output, stop, branch }
  // Interactive edit/break stops exit 0 mid-rebase; report them, never as done.
  if (exitedCleanly) {
    return { outcome: 'stopped', ...stopped }
  }
  if (restore && sameStop(before, stop)) {
    await restore()
  }
  return pausedRebaseResult(worktreePath, options, before, stopped)
}

/** Git's answer to `rebase --continue`; a stop at the next conflict is an answer too, so it never throws. */
async function runRebaseContinue(
  execution: ReturnType<typeof gitOptionsForWorktree>,
  config: string[],
  env: NodeJS.ProcessEnv
): Promise<{ output: string; exitedCleanly: boolean }> {
  try {
    const { stdout, stderr } = await gitExecFileAsync([...config, 'rebase', '--continue'], {
      ...execution,
      // A cancelled Continue must not release the worktree lock while Git still writes rebase state.
      terminationBarrier: 'wait-for-posix-group',
      env
    })
    return { output: joinGitOutput(stdout, stderr), exitedCleanly: true }
  } catch (error) {
    return { output: readGitErrorOutput(error), exitedCleanly: false }
  }
}

async function completedRebaseResult(
  worktreePath: string,
  options: GitRuntimeOptions,
  before: RebaseStopToken,
  branch: string | null,
  output: string
): Promise<ContinueRebaseResult> {
  const integratedUpstreamOid = takeOrcaRebaseProvenance(worktreePath, branch, before.incarnation)
  const headOid = integratedUpstreamOid ? await readHead(worktreePath, options) : null
  const autostashConflict = AUTOSTASH_REAPPLY_CONFLICT.test(output)
  return {
    outcome: autostashConflict ? 'completed_autostash_conflict' : 'completed',
    ...(autostashConflict ? { message: output } : {}),
    branch,
    ...(integratedUpstreamOid ? { integratedUpstreamOid } : {}),
    ...(headOid ? { headOid } : {})
  }
}

/** Why the rebase is still paused after Git refused to go on. */
async function pausedRebaseResult(
  worktreePath: string,
  options: GitRuntimeOptions,
  before: RebaseStopToken,
  stopped: { message: string; stop: RebaseStopToken; branch: string | null }
): Promise<ContinueRebaseResult> {
  const { message, stop } = stopped
  // Dropped empty picks advance the step without moving HEAD; exec failures leave no unmerged paths.
  const advanced = stop.head !== before.head || stop.step !== before.step
  if (advanced) {
    const conflicted = await hasUnmergedPaths(worktreePath, options)
    return { outcome: conflicted ? 'conflicted' : 'failed', ...stopped }
  }
  if (EMPTY_PICK_OUTPUT.test(message) && !(await hasUnmergedPaths(worktreePath, options))) {
    const indexBefore = await readRebaseIndexObservation(worktreePath, options)
    const hasStagedChanges = await readHasStagedChanges(worktreePath, options)
    const indexAfter = await readRebaseIndexObservation(worktreePath, options)
    if (indexBefore && indexBefore === indexAfter && !hasStagedChanges) {
      return { outcome: 'empty', ...stopped, indexObservation: indexAfter }
    }
  }
  return { outcome: 'failed', ...stopped }
}

// Every field must be known on both sides; a missing one can never prove it is the same stop.
function sameStop(a: RebaseStopToken, b: RebaseStopToken): boolean {
  return (
    a.head !== null &&
    a.step !== null &&
    a.incarnation !== null &&
    a.head === b.head &&
    a.step === b.step &&
    a.incarnation === b.incarnation
  )
}

export async function readRebaseStopToken(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<RebaseStopToken> {
  const gitDir = await resolveGitDir(worktreePath, options)
  const readState = async (file: string): Promise<string | null> => {
    for (const dir of ['rebase-merge', 'rebase-apply']) {
      try {
        return (await readFile(path.join(gitDir, dir, file), 'utf8')).trim()
      } catch {
        // Only one backend's directory exists.
      }
    }
    return null
  }
  // msgnum (merge backend) or next (apply backend) is the step; onto + orig-head name the run.
  const step = (await readState('msgnum')) ?? (await readState('next'))
  const onto = await readState('onto')
  const origHead = await readState('orig-head')
  // An identical abort and restart rewrites the same onto/orig-head; the new state dir does not.
  const runId = await readRebaseDirIdentity(gitDir)
  return {
    head: await readHead(worktreePath, options),
    step,
    incarnation: onto && origHead && runId ? `${runId}:${onto}:${origHead}` : null
  }
}

/** onto and orig-head of the paused run, so a caller can tell its own rebase from another. */
export async function readRebaseRunFiles(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<{ onto: string | null; origHead: string | null }> {
  const gitDir = await resolveGitDir(worktreePath, options)
  const read = async (file: string): Promise<string | null> => {
    for (const dir of ['rebase-merge', 'rebase-apply']) {
      try {
        return (await readFile(path.join(gitDir, dir, file), 'utf8')).trim()
      } catch {
        // Only one backend's directory exists.
      }
    }
    return null
  }
  return { onto: await read('onto'), origHead: await read('orig-head') }
}

/** The branch the paused rebase will update (its head-name file); null for a detached rebase. */
export async function readRebasingBranch(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  const gitDir = await resolveGitDir(worktreePath, options)
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    try {
      const ref = (await readFile(path.join(gitDir, dir, 'head-name'), 'utf8')).trim()
      return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null
    } catch {
      // Only one backend's directory exists.
    }
  }
  return null
}

/** Which rebase directory exists and its inode/birth time; null when no rebase is in progress. */
export async function readRebaseRunIdentity(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  return readRebaseDirIdentity(await resolveGitDir(worktreePath, options))
}

async function readHead(worktreePath: string, options: GitRuntimeOptions): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', '-q', 'HEAD'],
      gitOptionsForWorktree(worktreePath, options)
    )
    return stdout.trim() || null
  } catch {
    return null
  }
}

// `git ls-files -u` records contain `<mode> <oid> <stage>\t`; unanchored matching ignores WSL login-shell noise even without a trailing newline.
const UNMERGED_STAGE_RECORD = /[0-7]{6} [0-9a-f]{40,64} [1-3]\t/

async function hasUnmergedPaths(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  try {
    let found = false
    let tail = ''
    await gitStreamStdout(['ls-files', '-u', '--', ':/'], {
      cwd: worktreePath,
      ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
      onStdout: (chunk) => {
        const window = tail + chunk
        if (UNMERGED_STAGE_RECORD.test(window)) {
          found = true
          return true
        }
        tail = window.length > 80 ? window.slice(-80) : window
        return undefined
      }
    })
    return found
  } catch {
    return false
  }
}

async function readHasStagedChanges(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  try {
    await gitExecFileAsync(
      ['diff', '--quiet', '--cached', 'HEAD', '--'],
      gitOptionsForWorktree(worktreePath, options)
    )
    return false
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
      return true
    }
    throw error
  }
}
