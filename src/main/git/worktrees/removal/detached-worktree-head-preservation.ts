import { join } from 'node:path'
import { readGitAdminFile } from '../../../../shared/git/metadata/git-common-directory'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { getRuntimePathBasename } from '../../../../shared/file-access/cross-platform-path'
import { sanitizeBranchSlug } from '../../../../shared/source-control/ai/naming/branch-name-from-work'
import { CHECKPOINT_REFS_PREFIX } from '../../../native-chat/checkpoints/git-checkpoint-env'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { resolveGitDir } from '../../source-control/resolve-git-dir'
import { resolveUniqueBranchName } from '../checkout/branch-rename'
import { type RemoveWorktreeOptions, gitExecOptions } from '../worktree-operation-options'

/** `ownCommit` is the newest commit on `head` that is not a paused rebase's copy; absent means `head` itself. */
export type DetachedHead = { head: string; ownCommit?: string }

/** Re-read inside the delete slot: teardown after the caller's listing can still commit on the detached HEAD. */
export async function readDetachedHeadBeforeRemoval(
  worktreePath: string,
  listedHead: string,
  options: RemoveWorktreeOptions
): Promise<DetachedHead> {
  const listed = { head: listedHead }
  if (!listedHead) {
    return listed
  }
  try {
    // Read only this checkout (a full listing scales with every worktree); an empty prefix proves Git did not discover a parent repo.
    const [prefix, head] = (
      await gitExecFileAsync(
        ['rev-parse', '--show-prefix', 'HEAD'],
        gitExecOptions(worktreePath, options)
      )
    ).stdout.split(/\r?\n/)
    if (prefix !== '' || !head) {
      return listed
    }
    const ownCommit = await skipRebaseCopies(worktreePath, head, options).catch(() => head)
    return { head, ownCommit }
  } catch {
    return listed
  }
}

const REBASE_COPY_ACTION =
  /^(?:rebase|pull)(?: [^(]*)?(?: \(orca [a-f0-9]{8}\))? \((?:pick|edit)\): /

/** A branch paused mid-rebase still holds the originals of the commits Git copied, so walk past those copies. */
async function skipRebaseCopies(
  worktreePath: string,
  head: string,
  options: RemoveWorktreeOptions
): Promise<string> {
  const gitDir = await resolveGitDir(worktreePath, options)
  // Only the merge backend: the apply backend also logs hand-resolved commits as picks.
  const rebasing = await readGitAdminFile(join(gitDir, 'rebase-merge', 'head-name'), options.signal)
  if (!rebasing?.startsWith('refs/heads/')) {
    return head
  }
  const { stdout } = await gitExecFileAsync(
    [
      'reflog',
      'show',
      '--max-count=256',
      '--no-show-signature',
      '--format=%H%x09%P%x09%gs',
      'HEAD',
      '--'
    ],
    gitExecOptions(worktreePath, options)
  )
  let commit = head
  for (const line of stdout.split(/\r?\n/)) {
    const [logged, parent, action] = line.split('\t', 3)
    if (logged !== commit || !parent || !action || !REBASE_COPY_ACTION.test(action)) {
      break
    }
    commit = parent
  }
  return commit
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
  detached: DetachedHead,
  options: RemoveWorktreeOptions
): Promise<RemoveWorktreeResult> {
  return saveDetachedHead(repoPath, worktreePath, detached, options, ['--all'])
}

/** While Git still lists the checkout, its own HEAD must not count as a holder. Throws so the caller keeps the checkout. */
export async function preserveDetachedHeadBeforeWorktreeRemoval(
  repoPath: string,
  worktreePath: string,
  detached: DetachedHead,
  options: RemoveWorktreeOptions
): Promise<void> {
  const { unsavedDetachedHead } = await saveDetachedHead(
    repoPath,
    worktreePath,
    detached,
    options,
    ['--single-worktree', '--all']
  )
  if (unsavedDetachedHead) {
    throw new Error(
      `Orca couldn't keep its commits on a branch. Save them with: git branch <name> ${unsavedDetachedHead}`
    )
  }
}

async function saveDetachedHead(
  repoPath: string,
  worktreePath: string,
  { head, ownCommit = head }: DetachedHead,
  options: RemoveWorktreeOptions,
  holderRefArgs: readonly string[]
): Promise<RemoveWorktreeResult> {
  const execOptions = gitExecOptions(repoPath, options)
  if (await isHeadHeldByDurableRef(ownCommit, execOptions, holderRefArgs)) {
    return { branchDeleted: false, branchDeleteOutcome: 'detached' }
  }
  const folder = sanitizeBranchSlug(getRuntimePathBasename(worktreePath)).slice(0, 40)
  const baseName = `detached-${folder.replace(/-+$/, '') || 'workspace'}-${head.slice(0, 7)}`
  const branchName = await resolveUniqueBranchName(
    (args) => gitExecFileAsync(args, execOptions),
    [],
    baseName,
    (leaf) => leaf,
    ''
  )
  if (!branchName) {
    return unsavedDetachedHeadResult(head, `no free branch name starting with "${baseName}"`)
  }
  try {
    // The empty old value makes Git refuse to move a branch created since the name was picked.
    await gitExecFileAsync(['update-ref', `refs/heads/${branchName}`, head, ''], execOptions)
  } catch (error) {
    return unsavedDetachedHeadResult(head, error)
  }
  console.warn(`[git] Preserved detached HEAD ${head} on "${branchName}"`)
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'detached',
    preservedBranch: { branchName, head, reason: 'detached-commits' }
  }
}

// After a removal the checkout is gone, so report the recovery instead of failing the delete.
export function unsavedDetachedHeadResult(head: string, reason: unknown): RemoveWorktreeResult {
  console.warn(`[git] Failed to preserve detached HEAD ${head}`, reason)
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'detached',
    warning: `The workspace was deleted, but Orca couldn't keep its commits on a branch. Recover them with: git branch <name> ${head}`,
    unsavedDetachedHead: head
  }
}

async function isHeadHeldByDurableRef(
  head: string,
  execOptions: ReturnType<typeof gitExecOptions>,
  holderRefArgs: readonly string[]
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
    // Every ref in `holderRefArgs` counts, except checkpoint refs: checkpoint commits
    // are children of HEAD, and their refs are swept with the deleted workspace's chats.
    const { stdout } = await gitExecFileAsync(
      [
        'rev-list',
        '--max-count=1',
        head,
        '--not',
        `--exclude=${CHECKPOINT_REFS_PREFIX}/*`,
        ...holderRefArgs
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
