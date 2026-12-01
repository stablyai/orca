import type { OrcaRuntimeService } from '../../../orca-runtime'
import { mapWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import { ORCHESTRATION_FLEET_PAGE_MAX } from '../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import {
  isRemoteDispatchActive,
  type listRemoteDispatches
} from '../../db/remote-owned/remote-dispatch-records'
import {
  getRemoteRunLink,
  remoteRunLinkPinMatches,
  remoteServerPin,
  type RemoteRunLinkRow
} from '../../db/remote-owned/remote-run-links'
import { inServerTerms } from './remote-owned-answers'
import { callRemoteOwnedServer, type RemoteOwnedRuntime } from './remote-owned-calls'

export const LIVE_READ_TIMEOUT_MS = 3_000
export const LIVE_LIST_TOTAL_TIMEOUT_MS = 5_000
const LIVE_READ_CONCURRENCY = 4

export type RemoteLiveReadsRuntime = RemoteOwnedRuntime &
  Pick<OrcaRuntimeService, 'getPeerServerAnswerStatus'>

export type LiveRemoteProjection = Record<string, unknown>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified non-null, non-array object.
      (value as Record<string, unknown>)
    : null
}

function normalizeRemoteProjection(
  raw: unknown,
  serverName: string,
  link: RemoteRunLinkRow
): LiveRemoteProjection | null {
  const projection = asRecord(raw)
  const nextAction = asRecord(projection?.nextAction)
  if (
    !projection ||
    !asRecord(projection.stage) ||
    !asRecord(projection.liveness) ||
    !nextAction ||
    !Array.isArray(nextAction.argv)
  ) {
    return null
  }
  const normalized = inServerTerms(projection, { server: serverName, link })
  return {
    ...normalized,
    host: { kind: 'remote', id: serverName }
  }
}

async function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) {
    throw new Error('live read deadline exceeded')
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('live read deadline exceeded')), timeoutMs)
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

/** Verify the link's pairing pin matches before issuing a read, so a status read never closes a re-paired link. */
async function linkPinMatchesForRead(
  runtime: RemoteLiveReadsRuntime,
  link: RemoteRunLinkRow
): Promise<boolean> {
  try {
    const server = await runtime.resolveOrchestrationWorkerServer(link.environment_id)
    return remoteRunLinkPinMatches(link, remoteServerPin(server))
  } catch {
    return false
  }
}

async function fetchRemoteDispatchProjections(
  runtime: RemoteLiveReadsRuntime,
  link: RemoteRunLinkRow,
  dispatchIds: readonly string[],
  serverName: string,
  timeoutMs: number
): Promise<Map<string, LiveRemoteProjection>> {
  const requested = new Set(dispatchIds)
  const result = new Map<string, LiveRemoteProjection>()
  if (requested.size === 0 || timeoutMs <= 0) {
    return result
  }
  if (!(await linkPinMatchesForRead(runtime, link))) {
    return result
  }
  const answer = await callRemoteOwnedServer(runtime, link, {
    method: 'orchestration.workerList',
    params: { dispatchIds: [...requested] },
    timeoutMs,
    whileLink: ['open']
  })
  const workers = asRecord(answer)?.workers
  if (!Array.isArray(workers)) {
    return result
  }
  for (const item of workers) {
    const row = asRecord(item)
    const dispatchId = typeof row?.dispatchId === 'string' ? row.dispatchId : undefined
    if (!dispatchId || !requested.has(dispatchId)) {
      continue
    }
    const projection = normalizeRemoteProjection(row?.projection, serverName, link)
    if (projection) {
      result.set(dispatchId, projection)
    }
  }
  return result
}

export async function readLiveRemoteShowProjection(
  runtime: RemoteLiveReadsRuntime,
  link: RemoteRunLinkRow,
  dispatchId: string,
  serverName: string
): Promise<LiveRemoteProjection | null> {
  try {
    const projections = await withDeadline(
      fetchRemoteDispatchProjections(runtime, link, [dispatchId], serverName, LIVE_READ_TIMEOUT_MS),
      LIVE_READ_TIMEOUT_MS
    )
    return projections.get(dispatchId) ?? null
  } catch {
    return null
  }
}

export async function readLiveRemoteListProjections(
  runtime: RemoteLiveReadsRuntime,
  records: readonly ReturnType<typeof listRemoteDispatches>[number][],
  name: (environmentId: string, recorded: string | null) => Promise<string>
): Promise<Map<string, LiveRemoteProjection>> {
  const conversations = new Map<
    string,
    { environmentId: string; recorded: string | null; dispatchIds: string[] }
  >()
  for (const record of records) {
    if (record.link_state !== 'open' || !isRemoteDispatchActive(record)) {
      continue
    }
    const existing = conversations.get(record.conversation_id)
    if (existing) {
      existing.dispatchIds.push(record.dispatch_id)
    } else {
      conversations.set(record.conversation_id, {
        environmentId: record.environment_id,
        recorded: record.server_name,
        dispatchIds: [record.dispatch_id]
      })
    }
  }
  const projections = new Map<string, LiveRemoteProjection>()
  if (conversations.size === 0) {
    return projections
  }
  const db = runtime.getOrchestrationDb()
  const deadline = Date.now() + LIVE_LIST_TOTAL_TIMEOUT_MS
  const failedEnvironments = new Set<string>()
  const batches: {
    conversationId: string
    environmentId: string
    recorded: string | null
    dispatchIds: string[]
  }[] = []
  for (const [conversationId, info] of conversations) {
    for (let i = 0; i < info.dispatchIds.length; i += ORCHESTRATION_FLEET_PAGE_MAX) {
      batches.push({
        conversationId,
        environmentId: info.environmentId,
        recorded: info.recorded,
        dispatchIds: info.dispatchIds.slice(i, i + ORCHESTRATION_FLEET_PAGE_MAX)
      })
    }
  }
  await mapWithConcurrency(batches, LIVE_READ_CONCURRENCY, async (batch) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0 || failedEnvironments.has(batch.environmentId)) {
      return
    }
    const link = getRemoteRunLink(db, batch.conversationId)
    if (!link || link.state !== 'open') {
      return
    }
    const timeoutMs = Math.min(LIVE_READ_TIMEOUT_MS, remaining)
    try {
      const batchProjections = await withDeadline(
        (async () => {
          const serverName = await name(batch.environmentId, batch.recorded)
          return await fetchRemoteDispatchProjections(
            runtime,
            link,
            batch.dispatchIds,
            serverName,
            timeoutMs
          )
        })(),
        timeoutMs
      )
      for (const [dispatchId, projection] of batchProjections) {
        projections.set(dispatchId, projection)
      }
    } catch {
      failedEnvironments.add(batch.environmentId)
    }
  })
  return projections
}
