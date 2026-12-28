import type { OrcaRuntimeService } from '../../orca-runtime'
import { parseMemorySnapshotWorktrees } from '#shared/diagnostics/memory-snapshot-worktrees-parse'
import { foldFinishedPeaks, notePeak, usageKind } from '../db/hosts/work-usage-store'

const SAMPLE_EVERY_MS = 60_000
const SNAPSHOT_TIMEOUT_MS = 8_000
const BYTES_PER_MIB = 1024 * 1024
// A host's report is a claim: no single reading counts above this.
const MAX_SAMPLE_MIB = 64 * 1024

type SamplerRuntime = {
  parts: {
    orchestration: Pick<
      OrcaRuntimeService['parts']['orchestration'],
      'getOrchestrationDb' | 'callOrchestrationWorkerServer'
    >
  }
}

type RunningWork = { dispatchId: string; environmentId: string; worktreeId: string; kind: string }

// Remote Dispatches still running that this coordinator placed by profile (an explicit --ram is
// not a sizing of its kind), with the workspace the server made for them.
const RUNNING_SQL = `SELECT d.dispatch_id, d.environment_id, d.worktree_id, d.agent, n.profile
  FROM remote_dispatches d JOIN host_work_needs n ON n.dispatch_id = d.dispatch_id
  WHERE d.worktree_id IS NOT NULL AND n.profile != 'custom' AND d.task_settled_here = 0
    AND (CASE WHEN d.worker_state IS NULL THEN d.status IN ('pending', 'dispatched')
         ELSE d.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned') END)`

function listRunningWork(runtime: SamplerRuntime): RunningWork[] {
  return runtime.parts.orchestration
    .getOrchestrationDb()
    .db.prepare(RUNNING_SQL)
    .all()
    .flatMap((row) =>
      typeof row.dispatch_id === 'string' &&
      typeof row.environment_id === 'string' &&
      typeof row.worktree_id === 'string' &&
      typeof row.profile === 'string'
        ? [
            {
              dispatchId: row.dispatch_id,
              environmentId: row.environment_id,
              worktreeId: row.worktree_id,
              kind: usageKind(typeof row.agent === 'string' ? row.agent : null, row.profile)
            }
          ]
        : []
    )
}

/** One pass: each host running such work reports its workspaces' memory; peaks rise, finished
 *  runs move into their kind's history. A host that does not answer is skipped this time. */
export async function sampleWorkUsage(runtime: SamplerRuntime): Promise<void> {
  const running = listRunningWork(runtime)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const byHost = Map.groupBy(running, (work) => work.environmentId)
  await Promise.all(
    [...byHost].map(async ([environmentId, works]) => {
      try {
        const reply = await runtime.parts.orchestration.callOrchestrationWorkerServer(
          environmentId,
          'diagnostics.memory',
          undefined,
          SNAPSHOT_TIMEOUT_MS
        )
        const memory = new Map(
          (parseMemorySnapshotWorktrees(reply) ?? []).map((w) => [w.worktreeId, w.memory])
        )
        for (const work of works) {
          const bytes = memory.get(work.worktreeId)
          if (bytes !== undefined && bytes > 0) {
            notePeak(
              db,
              work.dispatchId,
              work.kind,
              Math.min(MAX_SAMPLE_MIB, bytes / BYTES_PER_MIB)
            )
          }
        }
      } catch {
        // Unreachable or too old to answer: its work keeps the peak it had.
      }
    })
  )
  foldFinishedPeaks(db, new Set(running.map((work) => work.dispatchId)))
}

const timers = new WeakMap<object, ReturnType<typeof setTimeout>>()

function hasOpenPeaks(runtime: SamplerRuntime): boolean {
  return !!runtime.parts.orchestration
    .getOrchestrationDb()
    .db.prepare('SELECT 1 FROM work_usage_peaks LIMIT 1')
    .get()
}

/** Samples once a minute while such work runs (or a finished run's peak is not yet folded); it
 *  stops by itself when idle, and placing remote work arms it again. */
export function armWorkUsageSampler(runtime: SamplerRuntime): void {
  if (timers.has(runtime)) {
    return
  }
  if (listRunningWork(runtime).length === 0 && !hasOpenPeaks(runtime)) {
    return
  }
  const timer = setTimeout(() => {
    void sampleWorkUsage(runtime)
      .catch((error) => console.warn('[orchestration] Work usage sample failed:', error))
      .finally(() => {
        timers.delete(runtime)
        armWorkUsageSampler(runtime)
      })
  }, SAMPLE_EVERY_MS)
  timer.unref?.()
  timers.set(runtime, timer)
}
