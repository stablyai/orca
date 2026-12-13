import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { getRuntimePathBasename } from '../../../../shared/file-access/cross-platform-path'
import { sanitizeBranchSlug } from '../../../../shared/source-control/ai/naming/branch-name-from-work'
import { CHECKPOINT_REFS_PREFIX } from '../../../native-chat/checkpoints/git-checkpoint-env'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { readRebasingBranch } from '../../source-control/mutations/rebase-continue'
import { resolveUniqueBranchName } from '../checkout/branch-rename'
import { type RemoveWorktreeOptions, gitExecOptions } from '../worktree-operation-options'

/** Re-read inside the delete slot: teardown after the caller's listing can still commit on the detached HEAD. */
export async function readDetachedHeadBeforeRemoval(
  worktreePath: string,
  listedHead: string,
  options: RemoveWorktreeOptions
): Promise<string> {
  if (!listedHead) {
    return ''
  }
  // A branch paused mid-rebase lists as detached, but the branch still holds its commits.
  if (await readRebasingBranch(worktreePath, options).catch(() => null)) {
    return ''
  }
  try {
    // Read only this checkout (a full listing scales with every worktree); an empty prefix proves Git did not discover a parent repo.
    const [prefix, head] = (
      await gitExecFileAsync(
        ['rev-parse', '--show-prefix', 'HEAD'],
        gitExecOptions(worktreePath, options)
      )
    ).stdout.split(/\r?\n/)
    return prefix === '' && head ? head : listedHead
  } catch {
    return listedHead
  }
}

/** Teardown may commit on a detached HEAD: expect that HEAD only while it holds the listed commit. */
export async function includeCommitsSinceListing<T extends { head: string }>(
  repoPath: string,
  listed: T | null,
  head: string,
  options: RemoveWorktreeOptions
): Promise<T | null> {
  if (!listed || !head || head === listed.head) {
    return listed
  }
  try {
    await gitExecFileAsync(
      ['merge-base', '--is-ancestor', listed.head, head],
      gitExecOptions(repoPath, options)
    )
  } catch {
    // Reset or rewritten since the listing, or Git cannot tell: the removal still refuses.
    return listed
  }
  return { ...listed, head }
}

/** A detached checkout has no branch to keep, so park commits no ref holds on a new one. Run after removal so the checkout's own HEAD no longer counts. */
export async function preserveDetachedHeadAfterWorktreeRemoval(
  repoPath: string,
  worktreePath: string,
  head: string,
  options: RemoveWorktreeOptions
): Promise<RemoveWorktreeResult> {
  const execOptions = gitExecOptions(repoPath, options)
  if (await isHeadHeldByDurableRef(head, execOptions)) {
    return { branchDeleted: false, branchDeleteOutcome: 'detached' }
  }
  const folder = sanitizeBranchSlug(getRuntimePathBasename(worktreePath)).slice(0, 40)
  const baseName = `detached-${folder.replace(/-+$/, '') || 'workspace'}-${head.slice(0, 7)}`
  try {
    const branchName = await resolveUniqueBranchName(
      (args) => gitExecFileAsync(args, execOptions),
      baseName,
      (leaf) => leaf,
      ''
    )
    if (!branchName) {
      return unsavedDetachedHeadResult(head, `no free branch name starting with "${baseName}"`)
    }
    // The empty old value makes Git refuse to move a branch created since the name was picked.
    await gitExecFileAsync(['update-ref', `refs/heads/${branchName}`, head, ''], execOptions)
    console.warn(`[git] Preserved detached HEAD ${head} of a removed worktree on "${branchName}"`)
    return {
      branchDeleted: false,
      branchDeleteOutcome: 'detached',
      preservedBranch: { branchName, head, reason: 'detached-commits' }
    }
  } catch (error) {
    return unsavedDetachedHeadResult(head, error)
  }
}

// The checkout is already gone, so report the recovery instead of failing the delete.
function unsavedDetachedHeadResult(head: string, reason: unknown): RemoveWorktreeResult {
  console.warn(`[git] Failed to preserve detached HEAD ${head} of a removed worktree`, reason)
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'detached',
    warning: `The workspace was deleted, but Orca couldn't keep its commits on a branch. Recover them with: git branch <name> ${head}`,
    unsavedDetachedHead: head
  }
}

async function isHeadHeldByDurableRef(
  head: string,
  execOptions: ReturnType<typeof gitExecOptions>
): Promise<boolean> {
  try {
    // Cheap check first: a walk over every ref costs seconds in repos with ~100k refs.
    const beyondDefault = await gitExecFileAsync(
      [
        'rev-list',
        '--ignore-missing',
        '--max-count=1',
        head,
        '--not',
        'refs/remotes/origin/HEAD',
        'HEAD'
      ],
      execOptions
    )
    if (!beyondDefault.stdout.trim()) {
      return true
    }
    // Every ref and other worktrees' HEADs count, except checkpoint refs: checkpoint commits
    // are children of HEAD, and their refs are swept with the deleted workspace's chats.
    const { stdout } = await gitExecFileAsync(
      [
        'rev-list',
        '--max-count=1',
        head,
        '--not',
        `--exclude=${CHECKPOINT_REFS_PREFIX}/*`,
        '--all'
      ],
      execOptions
    )
    return !stdout.trim()
  } catch (error) {
    // One broken ref fails the walk; an extra branch beats losing the commits.
    console.warn(`[git] Could not check whether a ref holds detached HEAD ${head}`, error)
    return false
  }
}
