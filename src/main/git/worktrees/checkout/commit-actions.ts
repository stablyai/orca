import type { Stats } from 'node:fs'
import { lstat, readFile, readlink } from 'node:fs/promises'
import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { join } from 'node:path'
import {
  detectConflictOperation,
  isSequencerStepUnapplied,
  pathExists,
  readOperationInProgress
} from '../../source-control/mutations/git-conflict-operation'
import { assertOperationRunIdentity } from '../../source-control/mutations/operation-run-identity'
import type { GitAbortOperationRequest } from '#shared/git/status/git-status-types'
import type { GitCommitAction, GitCommitActionResult } from '#shared/git/commands/git-commit-action'
import {
  readGitCommandFailureStderr,
  readGitCommandFailureText
} from '#shared/git/commands/git-command-failure-text'
import { gitFailureLine, withCheckoutLock } from './branch-switch'
import { runSequencerCommand } from './sequencer-command'
import { isShallowCloneBoundary } from './shallow-clone-boundary'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { bulkPathspecCommands } from '../../source-control/git-pathspec'
import { blobHash, compareHiddenFiles, type HiddenFile } from '../removal/hidden-file-conversions'
import { resolveGitDir } from '../../source-control/resolve-git-dir'
import {
  ignoreAbsence,
  parentGitPaths,
  worktreeHostPaths
} from '../../source-control/mutations/tracked-restore-guard'

function throwSequencerFailure(error: unknown): never {
  throw new Error(
    gitFailureLine(readGitCommandFailureStderr(error) ?? '') ??
      'Could not finish the operation. Refresh Source Control and try again.'
  )
}

async function commitActionDiffRefs(
  operationHead: string,
  execution: ReturnType<typeof gitOptionsForWorktree>
): Promise<string[]> {
  const { stdout } = await gitExecFileAsync(
    ['show', '--no-show-signature', '--no-patch', '--format=%P', operationHead, '--'],
    execution
  )
  const parents = stdout.trim().split(/\s+/).filter(Boolean)
  if (parents.length > 1) {
    try {
      const gitDir = await resolveGitDir(execution.cwd, execution)
      const opts = await readFile(join(gitDir, 'sequencer', 'opts'), 'utf8')
      const { stdout: mainline } = await gitExecFileAsync(
        ['config', '--file', '-', '--int', '--get', 'options.mainline'],
        { ...execution, stdin: opts }
      )
      const parent = parents[Number(mainline.trim()) - 1]
      if (parent) {
        return [parent, operationHead]
      }
    } catch {}
    // Single-item operations may omit opts; the union protects every possible resolution.
  }
  return [operationHead]
}

const NO_COMMIT_CREATED = 'Git did not create a commit. Check the checkout and try again.'

// git commit's status trailer for an empty commit; Orca pins Git output to English.
const NOTHING_TO_COMMIT = /^(?:nothing (?:added )?to commit|no changes added to commit)\b/m

// `git ls-files -u` records contain `<mode> <oid> <stage>\t`; unanchored matching ignores WSL login-shell noise even without a trailing newline.
const UNMERGED_STAGE_RECORD = /[0-7]{6} [0-9a-f]{40,64} [1-3]\t/

async function hasUnmergedEntries(
  execution: ReturnType<typeof gitOptionsForWorktree>
): Promise<boolean> {
  let found = false
  let tail = ''
  await gitStreamStdout(['ls-files', '-u', '--', ':/'], {
    cwd: execution.cwd,
    ...(execution.wslDistro ? { wslDistro: execution.wslDistro } : {}),
    ...(execution.signal ? { signal: execution.signal } : {}),
    ...(execution.admissionTier ? { admissionTier: execution.admissionTier } : {}),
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
}

async function finishEmptyCommitAction(
  operation: GitCommitAction,
  execution: ReturnType<typeof gitOptionsForWorktree>,
  action: 'apply' | 'continue',
  failure?: unknown
): Promise<GitCommitActionResult | undefined> {
  let emptyWithoutOperationState = false
  try {
    const inProgress = await readOperationInProgress(execution.cwd, execution)
    // git revert writes REVERT_HEAD only on conflict, so an empty single revert fails in `git commit`
    // with no state to skip. A sequencer directory means a paused multi-commit run, which stays refused.
    emptyWithoutOperationState =
      inProgress === null &&
      failure !== undefined &&
      NOTHING_TO_COMMIT.test(readGitCommandFailureText(failure)) &&
      !(await pathExists(join(await resolveGitDir(execution.cwd, execution), 'sequencer')))
    if (inProgress !== operation && !emptyWithoutOperationState) {
      return undefined
    }
    if (await hasUnmergedEntries(execution)) {
      return undefined
    }
    await gitExecFileAsync(
      ['diff-index', '--cached', '--quiet', '--ignore-submodules=none', 'HEAD', '--'],
      execution
    )
    if (action === 'continue') {
      const refs = await commitActionDiffRefs(
        operation === 'cherry-pick' ? 'CHERRY_PICK_HEAD' : 'REVERT_HEAD',
        execution
      )
      const { stdout: paths } = await gitExecFileAsync(
        [
          'diff-tree',
          '--no-commit-id',
          '--name-only',
          '-r',
          '-z',
          '--root',
          '-m',
          '--no-renames',
          '--ignore-submodules=none',
          ...refs,
          '--'
        ],
        execution
      )
      for (const args of bulkPathspecCommands(
        ['diff-files', '--quiet', '--ignore-submodules=none', '--'],
        paths.split('\0').filter(Boolean),
        execution.cwd,
        execution,
        'git'
      )) {
        await gitExecFileAsync(args, execution)
      }
    }
  } catch {
    return undefined
  }
  if (!emptyWithoutOperationState) {
    await runWithGitReadCacheInvalidation(() =>
      gitExecFileAsync([operation, '--skip'], {
        ...execution,
        env: { ...process.env, GIT_EDITOR: 'true' }
      })
    )
  }
  return {
    outcome: 'empty',
    message:
      operation === 'revert'
        ? 'Nothing to revert; the changes are already undone.'
        : 'Already applied, nothing to cherry-pick'
  }
}

// About 1.5 million paths; a larger listing refuses the action.
const COMMIT_PATHS_MAX_BUFFER = 256 * 1024 * 1024
// hash-object --stdin-paths cannot take a raw newline or leading quote.
const UNHASHABLE_PATH = /^"|[\r\n]/

/** Unlike checkout, Git's sequencer has no --no-overwrite-ignore option. */
async function mayOverwriteIgnoredFile(
  commitId: string,
  operation: GitCommitAction,
  execution: ReturnType<typeof gitOptionsForWorktree>
): Promise<boolean> {
  const { stdout } = await gitExecFileAsync(
    [
      'diff-tree',
      '--no-commit-id',
      '--raw',
      '-r',
      '-z',
      '--root',
      '--no-renames',
      '--no-abbrev',
      '--ignore-submodules=none',
      '--diff-filter=AMT',
      ...(operation === 'revert' ? ['-R'] : []),
      commitId,
      '--'
    ],
    { ...execution, maxBuffer: COMMIT_PATHS_MAX_BUFFER }
  )
  const fields = stdout.split('\0')
  const incoming = new Map<string, { mode: string; oid: string }>()
  // A parent folder or gitlink can reuse an existing directory; only a file there is in the way.
  const directories = new Set<string>()
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode, oid] = /^:[0-7]{6} ([0-7]{6}) [0-9a-f]+ ([0-9a-f]+) [AMT]$/.exec(fields[i]) ?? []
    const path = fields[i + 1]
    // A name that is not valid UTF-8 cannot be checked on disk.
    if (!mode || !oid || !path || path.includes('\uFFFD')) {
      return true
    }
    if (mode === '160000') {
      directories.add(path)
    } else {
      incoming.set(path, { mode, oid })
    }
    for (const parent of parentGitPaths(path)) {
      directories.add(parent)
    }
  }
  const { stdout: root } = await gitExecFileAsync(['rev-parse', '--show-toplevel'], execution)
  const { hostWorktree, toHostPath } = worktreeHostPaths(root.replace(/\r?\n$/, ''), {
    ...execution,
    wslDistro: wslDistroForCommand(execution.cwd, execution.wslDistro) ?? undefined
  })
  const occupied = new Map<string, Stats>()
  await forEachWithConcurrency([...incoming.keys(), ...directories], 16, async (path) => {
    const stats = await lstat(toHostPath(path)).catch(ignoreAbsence)
    if (stats && !(directories.has(path) && stats.isDirectory())) {
      occupied.set(path, stats)
    }
  })
  if (!occupied.size) {
    return false
  }
  const { stdout: ignoreCase } = await gitExecFileAsync(
    ['config', '--type=bool', '--default=false', '--get', 'core.ignorecase'],
    execution
  )
  const magic = ignoreCase.trim() === 'true' ? 'top,literal,icase' : 'top,literal'
  const sameNameFiles: HiddenFile[] = []
  for (const args of bulkPathspecCommands(
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--full-name', '-z', '--'],
    [...occupied.keys()],
    execution.cwd,
    execution,
    (path) => `:(${magic})${path}`
  )) {
    const { stdout: ignored } = await gitExecFileAsync(args, execution)
    for (const path of ignored.split('\0').filter(Boolean)) {
      const file = incoming.get(path)
      const stats = occupied.get(path)
      if (!file || !stats) {
        return true
      }
      if (stats.isSymbolicLink() && file.mode === '120000') {
        const target = await readlink(toHostPath(path), { encoding: 'buffer' })
        const hash = blobHash({ oid: file.oid, size: target.length })
        if (hash.update(target).digest('hex') !== file.oid) {
          return true
        }
      } else if (stats.isFile() && !UNHASHABLE_PATH.test(path)) {
        sameNameFiles.push({ path, mode: file.mode, oid: file.oid, size: stats.size })
      } else {
        return true
      }
    }
  }
  const changed = await compareHiddenFiles(sameNameFiles, { ...execution, cwd: hostWorktree })
  return changed.length > 0
}

export async function applyCommit(
  worktreePath: string,
  operation: GitCommitAction,
  commitId: string,
  options: GitRuntimeOptions = {}
): Promise<GitCommitActionResult> {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commitId)) {
    throw new Error('Expected a full git object id')
  }
  return withCheckoutLock(worktreePath, async () => {
    const execution = gitOptionsForWorktree(worktreePath, options)
    const inProgress = await readOperationInProgress(worktreePath, options)
    if (inProgress) {
      return {
        outcome: 'refused',
        message: `Finish or abort the ${inProgress} in progress before trying again.`
      }
    }
    const { stdout: parents } = await gitExecFileAsync(
      ['show', '--no-show-signature', '--no-patch', '--format=%P', commitId, '--'],
      execution
    )
    const parentIds = parents.trim().split(/\s+/).filter(Boolean)
    if (parentIds.length > 1) {
      return { outcome: 'refused', message: `Can't ${operation} a merge commit from here` }
    }
    if (parentIds.length === 0 && (await isShallowCloneBoundary(commitId, execution))) {
      return {
        outcome: 'refused',
        message:
          operation === 'revert'
            ? "Can't revert a shallow-clone boundary commit because its parent isn't in local history. Fetch more history first."
            : NO_COMMIT_CREATED
      }
    }
    // An unfinished check must refuse, never skip the guard.
    if (await mayOverwriteIgnoredFile(commitId, operation, execution).catch(() => true)) {
      return { outcome: 'refused', message: NO_COMMIT_CREATED }
    }
    const readHead = async () =>
      gitExecFileAsync(['rev-parse', '--verify', '--quiet', 'HEAD'], execution)
        .then(({ stdout }) => stdout.trim())
        .catch(() => null)
    const before = await readHead()
    let failure: unknown
    try {
      await runWithGitReadCacheInvalidation(() =>
        gitExecFileAsync([operation, '--no-edit', commitId], execution)
      )
    } catch (error) {
      failure = error
    }
    const commit = await readHead()
    const { stdout: branch } = await gitExecFileAsync(['branch', '--show-current'], execution)
    if (commit && commit !== before) {
      return {
        outcome: failure ? 'landed-with-warning' : 'landed',
        commitId: commit,
        branch: branch.trim(),
        ...(failure
          ? {
              message:
                readGitCommandFailureStderr(failure) ??
                'Git reported an error after creating the commit.'
            }
          : {})
      }
    }
    const stderr = readGitCommandFailureStderr(failure) ?? ''
    const empty = failure
      ? await finishEmptyCommitAction(operation, execution, 'apply', failure).catch(
          throwSequencerFailure
        )
      : undefined
    if (empty) {
      return empty
    }
    if (
      (await hasUnmergedEntries(execution)) &&
      (await detectConflictOperation(worktreePath, options)) === operation
    ) {
      return { outcome: 'conflicted' }
    }
    return {
      outcome: 'refused',
      message: /would be overwritten|local changes.*would|commit your changes or stash/i.test(
        stderr
      )
        ? 'Commit or stash your changes, then try again.'
        : (gitFailureLine(stderr) ?? NO_COMMIT_CREATED)
    }
  })
}

export async function recoverSequencer(
  worktreePath: string,
  operation: GitCommitAction,
  action: 'abort' | 'continue',
  options: GitRuntimeOptions = {},
  request: GitAbortOperationRequest = {}
): Promise<GitCommitActionResult | void> {
  if (operation !== 'cherry-pick' && operation !== 'revert') {
    throw new Error('Expected cherry-pick or revert')
  }
  return withCheckoutLock(worktreePath, async () => {
    const inProgress = await detectConflictOperation(worktreePath, options).catch(
      throwSequencerFailure
    )
    if (inProgress !== operation) {
      throw new Error(`There is no ${operation} in progress. Refresh Source Control and try again.`)
    }
    if (
      action === 'continue' &&
      (await isSequencerStepUnapplied(worktreePath, operation, options))
    ) {
      throw new Error(
        `Git stopped this ${operation} before applying its next step (for example, local changes were in the way), so continuing would skip it. Abort, or finish it in a terminal.`
      )
    }
    if (action === 'abort') {
      await assertOperationRunIdentity(
        worktreePath,
        operation,
        request.expectedRunIdentity,
        options
      )
    }
    const execution = gitOptionsForWorktree(worktreePath, options)
    return runWithGitReadCacheInvalidation(() => runSequencerCommand(operation, action, execution))
      .then(() => undefined)
      .catch(async (error: unknown) => {
        const empty =
          action === 'continue' && (await finishEmptyCommitAction(operation, execution, action))
        if (empty) {
          return empty
        }
        throw error
      })
      .catch(throwSequencerFailure)
  })
}
