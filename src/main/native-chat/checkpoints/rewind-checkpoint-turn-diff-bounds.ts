import type { AgentSessionTurnDiffBounds } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { isRepositoryFolderNotFound } from '../../git/command-runner/host-routing/missing-git-spawn-cwd'
import { type CheckpointGitTarget, runCheckpointGit } from './git-checkpoint-env'
import { CLEANUP_TIMEOUT_MS } from './rewind-checkpoint-budget'
import {
  isWorkspaceIgnored,
  resolveCaptureRepository,
  resolveCheckpointCommit
} from './git-checkpoint-repo-probe'
import type {
  RewindCheckpointRead,
  RewindCheckpointRow,
  RewindCheckpointStorage
} from './rewind-checkpoint-storage'

/**
 * The checkpoints a turn's diff compares; null while either side's baseline is gone, or when `filePath`
 * is given and the checkpoints never held it.
 */
export async function readTurnDiffBounds(
  storage: RewindCheckpointStorage,
  input: {
    sessionId: string
    itemId: string
    filePath?: string
    /** True when `filePath` is named from the session's own directory; otherwise from the repository's root. */
    fromSessionDirectory?: boolean
    signal?: AbortSignal
  }
): Promise<AgentSessionTurnDiffBounds | null> {
  const { sessionId, itemId, filePath, signal, fromSessionDirectory } = input
  if (storage.isClosed || signal?.aborted) {
    return null
  }
  const read = async <O extends RewindCheckpointRead>(operation: O) => {
    const value = await storage.read(operation, signal).catch(() => null)
    return signal?.aborted ? null : value
  }
  const row = await read({ kind: 'lookup', sessionId, itemId })
  if (!row || row.status !== 'ready') {
    return null
  }
  const after = await read({
    kind: 'next-opener',
    sessionId,
    itemId: row.itemId
  })
  if (!after || after.kind === 'unplaced') {
    return null
  }
  const later =
    after.kind === 'next' ? await read({ kind: 'lookup', sessionId, itemId: after.itemId }) : null
  // Why: a later turn ran here, so the working tree is past this turn's end even when that baseline is gone.
  if (
    after.kind === 'next' &&
    (!later ||
      later.status !== 'ready' ||
      later.cwd !== row.cwd ||
      later.wslDistro !== row.wslDistro)
  ) {
    return null
  }
  const target = (baseline: RewindCheckpointRow): CheckpointGitTarget => ({
    cwd: baseline.cwd,
    wslDistro: baseline.wslDistro,
    timeoutMs: CLEANUP_TIMEOUT_MS,
    ...(signal ? { signal } : {})
  })
  const commit = (baseline: RewindCheckpointRow) =>
    resolveCheckpointCommit(target(baseline), baseline.checkpointRef).catch(() => null)
  const holdsPath = filePath
    ? checkpointHoldsPath(
        target(row),
        row.checkpointRef,
        later?.checkpointRef ?? null,
        filePath,
        fromSessionDirectory === true
      )
    : Promise.resolve(true)
  const [beforeOid, afterOid, captured] = await Promise.all([
    commit(row),
    later ? commit(later) : null,
    holdsPath
  ])
  return beforeOid && (!later || afterOid) && captured ? { beforeOid, afterOid } : null
}

/**
 * Whether a checkpoint comparison can show this file's turn. Staging is `git add -A -- .` from the
 * session's directory, so a file outside it never changes between checkpoints, and an ignored file or a
 * nested repository's file never enters one.
 */
async function checkpointHoldsPath(
  target: CheckpointGitTarget,
  beforeRef: string,
  afterRef: string | null,
  filePath: string,
  fromSessionDirectory: boolean
): Promise<boolean> {
  try {
    const [repository, inBefore] = await Promise.all([
      resolveCaptureRepository(target),
      // Why: only a path named from the repository's root can be looked up before the prefix is known.
      fromSessionDirectory ? Promise.resolve(false) : pathInTree(target, beforeRef, filePath)
    ])
    // Why: a chat adopted from a sub-folder has its files named from the workspace's root, and any other
    // chat from the session's own directory, which is where its checkpoints stage from.
    const repoPath = fromSessionDirectory
      ? staysInsideDirectory(filePath) && `${repository.prefix}${filePath}`
      : filePath.startsWith(repository.prefix) && filePath
    if (!repository.topLevel || !repoPath) {
      return false
    }
    // Why: a file the user removed before the next baseline is held by the before checkpoint alone.
    const heldBefore =
      inBefore || (fromSessionDirectory && (await pathInTree(target, beforeRef, repoPath)))
    if (heldBefore || (afterRef && (await pathInTree(target, afterRef, repoPath)))) {
      return true
    }
    // Why: a later checkpoint holds where this turn ended, so today's checkout cannot qualify the file.
    if (afterRef) {
      return false
    }
    // No checkpoint holds the file yet, so it must be one the next staging would add.
    if (await isWorkspaceIgnored(target, repository.prefix)) {
      return false
    }
    return await pathWouldBeStaged(target, repoPath, repoPath.slice(repository.prefix.length))
  } catch (error) {
    // Why: a chat's folder can go after capture; nothing can be compared then, which is no failure.
    if (isRepositoryFolderNotFound(error)) {
      return false
    }
    throw error
  }
}

/** Neither absolute nor leading out of the directory with a parent step. */
function staysInsideDirectory(filePath: string): boolean {
  return (
    filePath !== '' &&
    !filePath.startsWith('/') &&
    !/^[a-zA-Z]:/.test(filePath) &&
    !filePath.split('/').includes('..')
  )
}

async function pathInTree(
  target: CheckpointGitTarget,
  ref: string,
  filePath: string
): Promise<boolean> {
  return (
    (
      await runCheckpointGit(target, ['cat-file', '-e', `${ref}^{commit}:${filePath}`], {
        allowNonZeroExit: true
      })
    ).exitCode === 0
  )
}

/** Tracked, or untracked without being ignored or inside an embedded repository. */
async function pathWouldBeStaged(
  target: CheckpointGitTarget,
  repoPath: string,
  relativePath: string
): Promise<boolean> {
  const git = (args: string[]) =>
    runCheckpointGit(target, ['--literal-pathspecs', ...args], {
      allowNonZeroExit: true
    })
  const [tracked, status] = await Promise.all([
    git(['ls-files', '--error-unmatch', '--', relativePath]),
    git([
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignored=matching',
      '--',
      relativePath
    ])
  ])
  if (tracked.exitCode === 0) {
    return true
  }
  // Status names paths from the repository root, and an embedded repository only as its folder.
  return status.stdout.split('\0').some((entry) => entry === `?? ${repoPath}`)
}
