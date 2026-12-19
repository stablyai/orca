import { mkdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { gitExecFileAsync } from '../../../../git/command-runner/git-exec-file'
import { captureWorktree } from '../session-archive/session-archive-git'

/** A reviewer's own copy of its worker's tree, and what to undo when the reviewer ends. */
export type ReviewerSnapshot = {
  commit: string
  /** Its own clone (objects shared through alternates, its own refs, no remote). */
  path: string
  /** The folder workspace the reviewer runs in. */
  workspaceId: string
  /** The worker's worktree, and the ref there that keeps the snapshot's objects from gc. */
  sourcePath: string
  ref: string
}

const REVIEWS_GROUP = 'Reviews'

/** Next to the worker's worktree, so the clone lands on the same volume (a pod's workspace
 *  volume, not its small home). */
function reviewsRoot(sourcePath: string): string {
  return join(dirname(sourcePath), '.orca-reviews')
}

export async function reviewsGroupId(runtime: OrcaRuntimeService, root: string): Promise<string> {
  const existing = runtime
    .listProjectGroups()
    .find((group) => group.name === REVIEWS_GROUP && group.parentPath === root)
  return (
    existing ??
    (await runtime.createProjectGroup({
      name: REVIEWS_GROUP,
      parentPath: root,
      createdFrom: 'manual'
    }))
  ).id
}

function git(cwd: string, args: string[]): Promise<unknown> {
  return gitExecFileAsync(args, { cwd })
}

/**
 * A reviewer's tree (arch §10): the worker's work as it is now (committed, staged, unstaged and
 * untracked, less secrets and very large files) committed in a private index, pinned on the
 * worker's repo by a temporary ref, and checked out detached in a shared clone with no remote. A
 * commit the reviewer makes lands only in that clone; the worker's HEAD, index, files and refs are
 * never touched.
 */
export async function makeReviewerSnapshot(
  runtime: OrcaRuntimeService,
  sourcePath: string,
  scratch: string
): Promise<ReviewerSnapshot> {
  const staging = join(scratch, 'snapshot-staging')
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const captured = await captureWorktree(sourcePath, staging, null)
  const commit = captured.snapshot ?? captured.head
  const id = randomUUID().slice(0, 8)
  const ref = `refs/orca/snapshots/${id}`
  await git(sourcePath, ['update-ref', ref, commit])
  const root = reviewsRoot(sourcePath)
  await mkdir(root, { recursive: true })
  const path = join(root, `${basename(sourcePath)}-review-${id}`)
  try {
    await git(root, ['clone', '--shared', '--no-checkout', '--quiet', '--', sourcePath, path])
    await git(path, ['checkout', '--quiet', '--detach', commit])
    await git(path, ['remote', 'remove', 'origin'])
    const workspace = await runtime.createFolderWorkspace({
      projectGroupId: await reviewsGroupId(runtime, root),
      name: `Review of ${basename(sourcePath)} (${commit.slice(0, 8)})`,
      folderPath: path
    })
    return { commit, path, workspaceId: workspace.folderWorkspace.id, sourcePath, ref }
  } catch (error) {
    await removeReviewerSnapshot(runtime, { commit, path, workspaceId: '', sourcePath, ref })
    throw error
  }
}

/** Removes a reviewer's folder workspace, clone and pinning ref; each step on its own. */
export async function removeReviewerSnapshot(
  runtime: OrcaRuntimeService,
  snapshot: ReviewerSnapshot
): Promise<void> {
  const steps = [
    snapshot.workspaceId
      ? runtime.deleteFolderWorkspace(snapshot.workspaceId, { discardUnsavedDrafts: true })
      : Promise.resolve(),
    rm(snapshot.path, { recursive: true, force: true }),
    git(snapshot.sourcePath, ['update-ref', '-d', snapshot.ref])
  ]
  for (const result of await Promise.allSettled(steps)) {
    if (result.status === 'rejected') {
      console.warn(
        '[orchestration] reviewer snapshot cleanup step failed',
        snapshot.path,
        result.reason
      )
    }
  }
}
