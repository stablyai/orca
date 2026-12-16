import type { AgentSessionTurnDiffBounds } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { resolveCheckpointCommit } from './git-checkpoint-repo-probe'
import { CLEANUP_TIMEOUT_MS } from './rewind-checkpoint-budget'
import type {
  RewindCheckpointRead,
  RewindCheckpointRow,
  RewindCheckpointStorage
} from './rewind-checkpoint-storage'

/** The checkpoints a turn's diff compares; null while either side's baseline is gone. */
export async function readTurnDiffBounds(
  storage: RewindCheckpointStorage,
  input: { sessionId: string; itemId: string; signal?: AbortSignal }
): Promise<AgentSessionTurnDiffBounds | null> {
  const { sessionId, itemId, signal } = input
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
  const commit = (baseline: RewindCheckpointRow) =>
    resolveCheckpointCommit(
      { ...baseline, ...(signal ? { signal } : {}), timeoutMs: CLEANUP_TIMEOUT_MS },
      baseline.checkpointRef
    ).catch(() => null)
  const [beforeOid, afterOid] = await Promise.all([commit(row), later ? commit(later) : null])
  return beforeOid && (!later || afterOid) ? { beforeOid, afterOid } : null
}
