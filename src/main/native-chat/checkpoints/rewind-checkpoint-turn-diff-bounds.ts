import type { AgentSessionTurnDiffBounds } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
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
  input: { sessionId: string; itemId: string; filePath?: string; signal?: AbortSignal }
): Promise<AgentSessionTurnDiffBounds | null> {
  const { sessionId, itemId, filePath, signal } = input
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
  const after = await read({ kind: 'next-opener', sessionId, itemId: row.itemId })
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
    ? checkpointHoldsPath(target(row), row.checkpointRef, later?.checkpointRef ?? null, filePath)
    : Promise.resolve(true)
  const [beforeOid, afterOid, captured] = await Promise.all([
    commit(row),
    later ? commit(later) : null,
    holdsPath
  ])
  return beforeOid && (!later || afterOid) && captured ? { beforeOid, afterOid } : null
}

/**
 * Whether the checkpoints hold `filePath`. Staging is `git add -A -- .` from the session's directory, so an
 * ignored file, a nested repository's file, or one outside that directory never enters a checkpoint.
 */
async function checkpointHoldsPath(
  target: CheckpointGitTarget,
  beforeRef: string,
  afterRef: string | null,
  filePath: string
): Promise<boolean> {
  const present = async (ref: string) =>
    (
      await runCheckpointGit(target, ['cat-file', '-e', `${ref}^{commit}:${filePath}`], {
        allowNonZeroExit: true
      })
    ).exitCode === 0
  if (await present(beforeRef)) {
    return true
  }
  if (afterRef) {
    return present(afterRef)
  }
  const { topLevel, prefix } = await resolveCaptureRepository(target)
  if (!topLevel || !filePath.startsWith(prefix)) {
    return false
  }
  if (await isWorkspaceIgnored(target, prefix)) {
    return false
  }
  const added = await runCheckpointGit(
    target,
    ['--literal-pathspecs', 'add', '--dry-run', '-A', '--', filePath.slice(prefix.length)],
    { allowNonZeroExit: true }
  )
  return added.exitCode === 0 && added.stdout.trim() !== ''
}
