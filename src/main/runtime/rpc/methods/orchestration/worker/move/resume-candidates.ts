import { errorMessage } from '#shared/errors/error-message'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { getTaskMoveGeneration } from '../../../../../orchestration/db/session-archive/session-archive-records'
import { remoteWorkUnfinishedHere } from '../../../../../orchestration/db/federation/leased-dispatch-facts'
import { dispatchStartedAfter } from '../../../../../orchestration/federation/lease/federation-lease-transitions'
import { parkedPoolPods } from '../../../../../orchestration/worker-join/pool-manager/parked-pool-pods'
import { listHostDrains } from '../../../../../orchestration/db/hosts/host-drain-store'
import { PROJECT_PROBE_MS } from '../../../../../orchestration/hosts/host-repo-selector'
import { resolveMoveRepo } from './worker-move-target-check'
import {
  canResumeOnSource,
  federationLeases,
  movingOperationOf,
  type DispatchLeaseEvent,
  type LeaseHost
} from './worker-move-leases'

/** What placement is asked for a lost worker's new host. */
export type WorkerTargetRequest = {
  taskId: string
  agent?: string
  /** The weight the worker was placed with; placement assumes heavy without it. */
  weight?: 'light' | 'heavy'
  /** The needs recorded at its start, so the resume asks for what the worker actually took. */
  profile?: string
  ramMib?: number
  diskMib?: number
  exclude: string[]
  needs: 'resume'
}

/** The runtime as resume sees it: placement's chooser when this build has one. */
export type ResumeHost = LeaseHost &
  Pick<OrcaRuntimeService, 'showRepo'> & {
    parts: {
      orchestration: Pick<
        OrcaRuntimeService['parts']['orchestration'],
        'listOrchestrationWorkerServers' | 'callOrchestrationWorkerServer'
      >
    }
  } & {
    readonly parts?: {
      readonly orchestration?: {
        pickWorkerTarget?: (request: WorkerTargetRequest) => Promise<unknown>
      }
    }
  }

const PickedTargets = lazyZodSchema(() =>
  z.object({ ok: z.literal(true), targets: z.array(z.string().nullable()) })
)
const PickRefused = lazyZodSchema(() => z.object({ ok: z.literal(false), reason: z.string() }))

// Why the last try found no host, per lost Dispatch: told to the Run when auto-resume gives up.
const refusals = new Map<string, string>()

export function noteResumeRefusal(dispatchId: string, reason: string): void {
  refusals.set(dispatchId, reason)
}

export function takeResumeRefusal(dispatchId: string): string | undefined {
  const reason = refusals.get(dispatchId)
  refusals.delete(dispatchId)
  return reason
}

/**
 * Where a lost worker may resume, best first (`here` is this coordinator): placement's choice, then
 * every other paired server whose lease is live or absent and that is not draining, so a host
 * placement ranked out (e.g. full) is still tried before the worker stays lost. Hosts without the
 * worker's project are dropped. Away, suspect, lost and left servers never take a resume.
 */
export async function resumeCandidates(
  runtime: ResumeHost,
  event: DispatchLeaseEvent
): Promise<string[]> {
  const exclude = canResumeOnSource(runtime, event.dispatchId, event.environmentId)
    ? []
    : [event.environmentId]
  // Called as the part's method: placement's chooser reads its hosts through `this`.
  const placement = runtime.parts?.orchestration
  const pick = placement?.pickWorkerTarget
    ? (request: WorkerTargetRequest): Promise<unknown> =>
        Promise.resolve().then(() => placement.pickWorkerTarget?.(request))
    : null
  const placed = pick ? await placementTargets(runtime, pick, event, exclude) : []
  const servers = await runtime.parts.orchestration.listOrchestrationWorkerServers().catch(() => [])
  const states = serverLeaseStates(runtime)
  const drains = listHostDrains(runtime.parts.orchestration.getOrchestrationDb())
  const live = servers
    .filter((server) => {
      const state = states.get(server.environmentId)
      return (
        !exclude.includes(server.environmentId) &&
        !drains.has(server.environmentId) &&
        (state === undefined || state === 'live')
      )
    })
    .map((server) => server.environmentId)
  return await withProject(runtime, event, [...new Set([...placed, ...live])])
}

/** Keeps the targets where the worker's project exists; all of them when its project has no portable name. */
async function withProject(
  runtime: ResumeHost,
  event: DispatchLeaseEvent,
  targets: string[]
): Promise<string[]> {
  const source = { taskId: event.taskId, environmentId: event.environmentId, conversationId: null }
  const selector = await resolveMoveRepo(runtime, source, undefined, false).catch(() => undefined)
  // A path or id names a checkout on the lost host only; the resume resolves it from its archive.
  if (!selector?.startsWith('name:') || targets.length === 0) {
    return targets
  }
  const found = await Promise.all(
    targets.map((target) =>
      (target === 'here'
        ? runtime.showRepo(selector)
        : runtime.parts.orchestration.callOrchestrationWorkerServer(
            target,
            'repo.show',
            { repo: selector },
            PROJECT_PROBE_MS
          )
      ).then(
        () => true,
        () => false
      )
    )
  )
  const kept = targets.filter((_, index) => found[index])
  if (kept.length < targets.length) {
    const skipped = targets.filter((_, index) => !found[index])
    noteResumeRefusal(event.dispatchId, `no project ${selector} on ${skipped.join(', ')}`)
  }
  return kept
}

/** Placement's live hosts that accept the work, run the agent and share no login, in its order. */
async function placementTargets(
  runtime: ResumeHost,
  pick: (request: WorkerTargetRequest) => Promise<unknown>,
  event: DispatchLeaseEvent,
  exclude: string[]
): Promise<string[]> {
  const record = getRemoteDispatch(
    runtime.parts.orchestration.getOrchestrationDb(),
    event.dispatchId
  )
  const recorded = recordedNeeds(runtime, event.dispatchId)
  const answer: unknown = await pick({
    taskId: event.taskId,
    ...(record?.agent ? { agent: record.agent } : {}),
    ...recorded,
    exclude,
    needs: 'resume'
  }).catch((error: unknown) => ({
    ok: false,
    reason: errorMessage(error)
  }))
  const parsed = PickedTargets.safeParse(answer)
  if (!parsed.success) {
    // A refusal names why nothing fits; the next try asks again.
    const refused = PickRefused.safeParse(answer)
    const reason = refused.success ? refused.data.reason : 'placement gave no answer'
    console.warn('[orchestration] no host to resume a lost worker on', event.dispatchId, reason)
    noteResumeRefusal(event.dispatchId, reason)
    return []
  }
  return parsed.data.targets.map((target) => target ?? 'here')
}

/** The weight and needs placement recorded for the worker's start; none on builds without them. */
function recordedNeeds(
  runtime: ResumeHost,
  dispatchId: string
): Pick<WorkerTargetRequest, 'weight' | 'profile' | 'ramMib' | 'diskMib'> {
  try {
    const row = runtime.parts.orchestration
      .getOrchestrationDb()
      .db.prepare(
        `SELECT weight, profile, ram_mib, disk_mib FROM host_work_needs
          WHERE dispatch_id = ? ORDER BY created_at DESC LIMIT 1`
      )
      .get(dispatchId)
    if (!row) {
      return {}
    }
    const weight = row.weight === 'light' || row.weight === 'heavy' ? row.weight : undefined
    // A named profile carries its own sizes; only a custom one needs them spelled out.
    const custom = row.profile === 'custom'
    return {
      ...(weight ? { weight } : {}),
      ...(typeof row.profile === 'string' && !custom ? { profile: row.profile } : {}),
      ...(custom && typeof row.ram_mib === 'number' ? { ramMib: row.ram_mib } : {}),
      ...(custom && typeof row.disk_mib === 'number' ? { diskMib: row.disk_mib } : {})
    }
  } catch {
    return {}
  }
}

export function serverLeaseStates(runtime: LeaseHost): Map<string, string> {
  const servers = federationLeases(runtime)?.list().servers ?? []
  return new Map(servers.map((server) => [server.environmentId, server.state]))
}

/** Lost by its lease, or made before its server was lost or its pool pod deleted (parked, never lost). */
export function knownLost(runtime: LeaseHost, dispatchId: string): boolean {
  const leases = federationLeases(runtime)
  if (!leases) {
    return false
  }
  if (leases.getDispatchLease(dispatchId)?.state === 'lost') {
    return true
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const record = getRemoteDispatch(db, dispatchId)
  if (!record || !remoteWorkUnfinishedHere(db, dispatchId)) {
    return false
  }
  const server = leases.list().servers.find((s) => s.environmentId === record.environment_id)
  const goneAt =
    server?.state === 'lost'
      ? server.lostAt
      : server?.state === 'away' && parkedPoolPods().has(record.environment_id)
        ? server.awaySince
        : null
  return (
    goneAt !== null &&
    goneAt !== undefined &&
    !dispatchStartedAfter(record.created_at, null, goneAt)
  )
}

/** Still lost and unresolved: nothing came back or re-placed it meanwhile. */
export function stillLost(runtime: LeaseHost, dispatchId: string): boolean {
  const lease = federationLeases(runtime)?.getDispatchLease(dispatchId)
  if (!knownLost(runtime, dispatchId)) {
    return false
  }
  if (!lease || lease.resolution === null) {
    return true
  }
  // A resume that failed keeps its `moving` claim; the next try continues that same move.
  const operation = movingOperationOf(lease)
  const taskId = getRemoteDispatch(
    runtime.parts.orchestration.getOrchestrationDb(),
    dispatchId
  )?.task_id
  const move =
    operation && taskId
      ? getTaskMoveGeneration(runtime.parts.orchestration.getOrchestrationDb(), taskId)
      : undefined
  return (
    move?.state === 'failed' &&
    move.operation_id === operation &&
    move.current_dispatch_id === dispatchId
  )
}

/** Who a move nobody typed starts as: the Run's bound coordinator, else whoever made the Task,
 *  since a start from anyone else is refused for its Run. */
export function moveCallerForTask(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  taskId: string,
  fallback: string
): string {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const task = db.tasks.getTask(taskId)
  return (
    (task ? db.runs.getRun(task.run_id)?.coordinator_handle : null) ??
    task?.created_by_terminal_handle ??
    fallback
  )
}
