import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureWorktree, type PackedRepo } from './session-archive-git'
import { emitTurnSnapshot, type TurnSnapshot } from './turn-snapshot-hooks'

/** The snapshot of a capture, as listeners see it. */
export function turnSnapshotOf(
  repo: PackedRepo,
  context: { dispatchId: string; taskId: string; worktreePath: string }
): TurnSnapshot {
  return {
    ...context,
    head: repo.head,
    commit: repo.snapshot ?? repo.head,
    tree: repo.tree,
    baseSha: repo.base.sha
  }
}

/**
 * A host that archives nothing still captures the turn when something listens (a review): the
 * snapshot commit is written to the repo's objects, the private index to a temp folder.
 */
export async function captureTurnSnapshotOnly(args: {
  dispatchId: string
  taskId: string
  worktreePath: string
  baseBranch: string | null
  stillAtFence: () => boolean
}): Promise<void> {
  const staging = await mkdtemp(join(tmpdir(), 'orca-turn-snapshot-'))
  try {
    const repo = await captureWorktree(args.worktreePath, staging, args.baseBranch)
    if (args.stillAtFence()) {
      emitTurnSnapshot(turnSnapshotOf(repo, args))
    }
  } catch (error) {
    console.warn('[orchestration] capturing a turn snapshot failed', args.dispatchId, error)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
