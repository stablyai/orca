import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { findEnclosingGitDir } from '../../git/source-control/resolve-git-dir'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import { resolveCheckpointCommit } from './git-checkpoint-repo-probe'

// Git refs are shared across linked checkouts. Persist the local folder identity in the ref name.
export async function checkpointDirectorySuffix(cwd: string): Promise<string> {
  const [folder, repo, info] = await Promise.all([
    realpath(cwd),
    findEnclosingGitDir(cwd),
    stat(cwd, { bigint: true })
  ])
  if (!repo || folder !== cwd || !info.isDirectory()) {
    throw new Error('Cannot verify the chat folder for file rewind.')
  }
  const identity = [
    folder,
    repo.worktreeRoot,
    await realpath(repo.gitDir),
    await realpath(repo.commonDir),
    `${info.dev}:${info.ino}:${info.birthtimeNs}`
  ]
  const hash = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 24)
  return `-dir-${hash}`
}

export async function verifyCheckpointDirectory(
  cwd: string,
  ref: string,
  context?: { topLevel: string; cwdPrefix: string }
): Promise<void> {
  const suffix = ref.match(/-dir-[a-f0-9]{24}$/)?.[0]
  if (!suffix) {
    return
  }
  if (
    (context && resolve(context.topLevel, context.cwdPrefix) !== cwd) ||
    (await checkpointDirectorySuffix(cwd)) !== suffix
  ) {
    throw new Error('The chat folder or checkout changed after capture.')
  }
}

export async function hasGitCheckpointRef(
  target: CheckpointGitTarget,
  checkpointRef: string
): Promise<boolean> {
  await verifyCheckpointDirectory(target.cwd, checkpointRef)
  return (await resolveCheckpointCommit(target, checkpointRef)) !== null
}
