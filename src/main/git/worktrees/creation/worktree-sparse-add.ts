import { toWslExecutionSpace } from '#shared/file-access/wsl-paths'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { unconfirmedCheckoutAtPathError } from '#shared/worktree/removal/removal'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { readCheckoutMarkerIdentity } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { retryOnGitLockContention } from '#shared/git/commands/git-lock-contention'
import { resolveRevParsePath } from '../catalog/worktree-path-comparison'
import { readWorktreeHeadOid } from '../catalog/worktree-list-reader'
import { verifySkippedPathsAbsent } from './verify-skipped-paths-absent'
import { forceDeleteLocalBranch } from '../removal/worktree-branch-removal'
import { addWorktreeDeferringLocalBaseUpdate } from './worktree-add'
import { trackReusedBranchRemoteBase } from './worktree-add-base-config'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import type {
  AddWorktreeOptions,
  AddWorktreeResult,
  GitWorktreeExecOptions,
  SparseWorktreeCreateError
} from '../worktree-operation-options'
import {
  getErrorCode,
  gitExecOptions,
  resolveWorktreeAddTimeoutMs
} from '../worktree-operation-options'
import { removeWorktree, StagedCheckoutMarkerError } from '../removal/worktree-removal'
import { invalidateSparseCheckoutState } from '../sparse-checkout/worktree-sparse-checkout-cache'

export async function addSparseWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
  directories: string[],
  baseBranch?: string,
  refreshLocalBaseRef = false,
  options: AddWorktreeOptions & { existingBranchHead?: string } = {}
): Promise<AddWorktreeResult> {
  let checkoutRemoved = false
  let rollback: (() => Promise<void>) | undefined
  try {
    const added = await addWorktreeDeferringLocalBaseUpdate(
      repoPath,
      worktreePath,
      branch,
      baseBranch,
      refreshLocalBaseRef,
      true,
      options
    )
    const verifyRoot = options.verifyCheckoutRoot
    const cleanup = { wslDistro: options.wslDistro, spawnOnWorkerThread: true }
    const verification = { ...cleanup, timeout: options.timeout }
    const [expectedMarker, expectedHead] = await Promise.all([
      readCheckoutMarkerIdentity(worktreePath, options),
      options.checkoutExistingBranch
        ? (options.existingBranchHead ?? readWorktreeHeadOid(worktreePath, verification))
        : added.startOid
    ])
    const verifyCheckout = async () => {
      await verifyRoot?.()
      if (
        !expectedMarker ||
        (await readCheckoutMarkerIdentity(worktreePath, options)) !== expectedMarker
      ) {
        throw unconfirmedCheckoutAtPathError(worktreePath)
      }
    }
    if (verifyRoot) {
      if (!expectedMarker) {
        throw unconfirmedCheckoutAtPathError(worktreePath)
      }
      await verifyRoot()
    }
    rollback = async () => {
      if (!expectedHead) {
        throw unconfirmedCheckoutAtPathError(worktreePath)
      }
      await verifyCheckout()
      const { stdout: index } = await gitExecFileAsync(
        ['rev-parse', '--git-path', 'index'],
        gitExecOptions(worktreePath, verification)
      )
      const requireEmpty = await missingIndex(
        worktreePath,
        index.replace(/\r?\n$/, ''),
        verification
      )
      if (!requireEmpty) {
        await gitExecFileAsync(
          ['diff-index', '--cached', '--quiet', '--ignore-submodules=none', 'HEAD', '--'],
          gitExecOptions(worktreePath, verification)
        )
      }
      const deletion = new AbortController()
      let deadline: ReturnType<typeof setTimeout> | undefined
      try {
        await removeWorktree(repoPath, worktreePath, false, {
          emptyCheckoutBranch: requireEmpty ? branch : undefined,
          ...cleanup,
          deleteBranch: false,
          checkoutDeleteSignal: deletion.signal,
          expectedMarker,
          beforeCheckoutDelete: async () => {
            // Bound Git verification and removal, excluding time queued behind other deletes.
            deadline ??= setTimeout(
              () => deletion.abort(),
              options.timeout ?? resolveWorktreeAddTimeoutMs()
            )
            const checks = { ...cleanup, signal: deletion.signal }
            return waitForPromiseWithSignal(
              verifySparseRollback(
                worktreePath,
                branch,
                expectedHead,
                requireEmpty ? undefined : directories,
                verifyCheckout,
                checks
              ),
              deletion.signal
            )
          }
        })
      } finally {
        clearTimeout(deadline)
      }
      checkoutRemoved = true
      if (!options.checkoutExistingBranch) {
        // A commit made after the last check must still defeat branch deletion.
        const signal = AbortSignal.timeout(options.timeout ?? resolveWorktreeAddTimeoutMs())
        await runWithGitReadCacheInvalidation(() =>
          forceDeleteLocalBranch(
            repoPath,
            branch,
            expectedHead,
            // Bound admission, but never interrupt a ref writer while Git holds a lock.
            (args, cwd) => gitExecFileAsync(args, { cwd, ...cleanup, admissionSignal: signal }),
            { ...cleanup, signal }
          )
        )
      }
    }
    const [checkoutWorkersArgs] = await Promise.all([
      checkoutWorkersGitArgs(worktreePath, options),
      // Why: init is a multi-step config migration that skips itself once begun, so it is never retried.
      gitExecFileAsync(['sparse-checkout', 'init', '--cone'], gitExecOptions(worktreePath, options))
    ])
    const setSparseDirectories = (skipChecks: boolean) =>
      gitExecFileAsync(
        ['sparse-checkout', 'set', ...(skipChecks ? ['--skip-checks'] : []), '--', ...directories],
        { ...gitExecOptions(worktreePath, options), admissionClass: 'checkout' }
      )
    await retryOnGitLockContention(async () => {
      try {
        return await setSparseDirectories(false)
      } catch (error) {
        // Why: Git refuses directories like app/[locale] as patterns unless told to skip that check;
        // the plain attempt comes first because Git before 2.35 has no --skip-checks.
        if (!directories.some((directory) => /[*?[\]\\]/.test(directory))) {
          throw error
        }
        try {
          return await setSparseDirectories(true)
        } catch {
          // A Git too old for --skip-checks keeps its original, clearer error.
          throw error
        }
      }
    })
    invalidateSparseCheckoutState(repoPath, worktreePath)
    await gitExecFileAsync([...checkoutWorkersArgs, 'checkout', branch], {
      ...gitExecOptions(worktreePath, options),
      admissionClass: 'checkout'
    })
    rollback = undefined
    if (verifyRoot) {
      await verifyCheckout()
    }
    if (options.checkoutExistingBranch) {
      await runWithGitReadCacheInvalidation(() =>
        trackReusedBranchRemoteBase(worktreePath, branch, options)
      )
    }
    added.updateCheckedOutLocalBase?.()
    return added.result
  } catch (error) {
    const wrapped: SparseWorktreeCreateError =
      error instanceof Error ? (error as SparseWorktreeCreateError) : new Error(String(error))
    if (rollback) {
      try {
        await rollback()
      } catch (failure) {
        wrapped.cleanupFailed = true
        const detail =
          failure instanceof StagedCheckoutMarkerError
            ? failure.message
            : checkoutRemoved
              ? `the worktree was removed but branch "${branch}" could not be deleted`
              : `Orca could not safely remove "${worktreePath}". Check for edits and detached commits. Only if this is the failed checkout and nothing needs saving, run git worktree remove --force -- <path> from the main checkout. Retry with the existing branch`
        wrapped.message = `${wrapped.message} (cleanup also failed — ${detail})`
      }
    }
    throw wrapped
  }
}

// An empty commit compares clean even when Git never wrote the index.
async function missingIndex(worktreePath: string, index: string, options: GitWorktreeExecOptions) {
  if (!index || /[\r\n\uFFFD]/.test(index)) {
    throw unconfirmedCheckoutAtPathError(worktreePath)
  }
  const { statPath } = getLocalWorktreePathAccess(options, worktreePath)
  const file = resolveRevParsePath(toWslExecutionSpace(worktreePath), index)
  try {
    await statPath(file)
    return false
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') {
      throw error
    }
    return true
  }
}

async function verifySparseRollback(
  worktreePath: string,
  branch: string,
  expectedHead: string,
  directories: string[] | undefined,
  verifyCheckout: () => Promise<void>,
  options: GitWorktreeExecOptions
): Promise<void> {
  const requireEmpty = directories === undefined
  await verifyRollbackFiles(worktreePath, requireEmpty, options)
  if (directories) {
    await verifySkippedPathsAbsent(worktreePath, directories, options)
  }
  // A failed checkout hook can move or detach HEAD without changing the checkout marker.
  const { stdout } = await gitExecFileAsync(
    [
      'rev-parse',
      '--show-prefix',
      'HEAD',
      '--symbolic-full-name',
      'HEAD',
      ...(requireEmpty ? ['--git-path', 'index'] : [])
    ],
    gitExecOptions(worktreePath, options)
  )
  const [prefix, head, ref, index, ...extra] = stdout.replace(/\r?\n$/, '').split(/\r?\n/)
  if (prefix !== '' || head !== expectedHead || ref !== `refs/heads/${branch}`) {
    throw unconfirmedCheckoutAtPathError(worktreePath)
  }
  if (
    requireEmpty &&
    (!index || extra.length || !(await missingIndex(worktreePath, index, options)))
  ) {
    throw unconfirmedCheckoutAtPathError(worktreePath)
  }
  await verifyCheckout()
  // Recheck for arrivals while verifying HEAD without materializing a directory in Electron.
  await verifyRollbackFiles(worktreePath, requireEmpty, options)
}

async function verifyRollbackFiles(
  worktreePath: string,
  requireEmpty: boolean,
  options: GitWorktreeExecOptions
): Promise<void> {
  const exec = gitExecOptions(worktreePath, options)
  // Even non-forced worktree removal discards ignored files.
  const { stdout: files } = await gitExecFileAsync(
    ['ls-files', '--others', '--directory', ...(requireEmpty ? ['--cached'] : [])],
    { ...exec, maxBuffer: 4096 }
  )
  if (files) {
    throw unconfirmedCheckoutAtPathError(worktreePath)
  }
}
