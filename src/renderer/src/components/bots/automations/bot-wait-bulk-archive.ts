// Host-scoped bulk archive for ended one-time waits across local and paired servers.
import { AUTOMATION_ARCHIVE_ENDED_WAITS_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import { MAX_ARCHIVE_ENDED_WAITS_BATCH_SIZE } from '#shared/automations/once-wait-archive'
import { errorMessage } from '#shared/errors/error-message'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { getAutomationTargetFromHostId } from '@/components/automations/hosts/automation-host-client'
import { botHostHasCapability } from '@/lib/bot-host-capability'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'

export type EndedWaitHostTarget = {
  hostId: ExecutionHostId
  botId: string
  automationId: string
}

type GroupedHostEndedWaits = {
  hostId: ExecutionHostId
  automationIds: string[]
}

type ArchiveEndedWaitsParams = {
  botId?: string
  automationIds?: string[]
}

type ArchiveEndedWaitsRpcResult = RpcResultByMethod['automation.archiveEndedWaits']

type BulkArchiveAcrossHostsSummary = {
  archivedCount: number
  preservedCount: number
  failedCount: number
  archivedIdsByHost: Record<string, string[]>
  failedIdsByHost: Record<string, string[]>
  unsupportedHostIds: ExecutionHostId[]
  failedHosts: { hostId: ExecutionHostId; error: string }[]
}

type HostChunkOutcome = {
  hostId: ExecutionHostId
  archivedIds: string[]
  archivedCount: number
  preservedCount: number
  failedIds: string[]
  failedCount: number
  succeededChunks: number
  error: string | null
}

function chunkIds(ids: readonly string[], size = MAX_ARCHIVE_ENDED_WAITS_BATCH_SIZE): string[][] {
  const chunks: string[][] = []
  for (let offset = 0; offset < ids.length; offset += size) {
    chunks.push(ids.slice(offset, offset + size))
  }
  return chunks
}

async function archiveHostChunks(
  group: GroupedHostEndedWaits,
  callArchive: (
    hostId: ExecutionHostId,
    params: ArchiveEndedWaitsParams
  ) => Promise<ArchiveEndedWaitsRpcResult>
): Promise<HostChunkOutcome> {
  const chunks = chunkIds(group.automationIds)
  const archivedIds: string[] = []
  const failedIds: string[] = []
  let archivedCount = 0
  let preservedCount = 0
  let failedCount = 0
  let succeededChunks = 0
  let error: string | null = null

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index]
    if (!chunk) {
      continue
    }
    try {
      const result = await callArchive(group.hostId, { automationIds: chunk })
      succeededChunks += 1
      archivedCount += result.archivedCount
      preservedCount += result.preservedCount
      archivedIds.push(...result.archivedIds)
      const chunkFailedIds = result.failedIds ?? []
      const chunkFailedCount = result.failedCount ?? chunkFailedIds.length
      if (chunkFailedCount > 0 || chunkFailedIds.length > 0) {
        failedIds.push(...chunkFailedIds)
        failedCount += chunkFailedCount > 0 ? chunkFailedCount : chunkFailedIds.length
        error ??= result.error ?? ''
      }
    } catch (caught) {
      const remaining = chunks.slice(index).flat()
      failedIds.push(...remaining)
      failedCount += remaining.length
      error ??= errorMessage(caught)
      break
    }
  }

  return {
    hostId: group.hostId,
    archivedIds,
    archivedCount,
    preservedCount,
    failedIds,
    failedCount,
    succeededChunks,
    error
  }
}

/** Groups ended waits by owning host while deduplicating repeated automation ids. */
export function groupEndedWaitsByHost(
  targets: readonly EndedWaitHostTarget[]
): GroupedHostEndedWaits[] {
  const byHost = new Map<ExecutionHostId, Set<string>>()
  for (const target of targets) {
    let ids = byHost.get(target.hostId)
    if (!ids) {
      ids = new Set<string>()
      byHost.set(target.hostId, ids)
    }
    ids.add(target.automationId)
  }
  return Array.from(byHost, ([hostId, ids]) => ({
    hostId,
    automationIds: [...ids]
  }))
}

/** Dispatches host-scoped archive RPCs with capability gating, 1,000-id chunking, and per-host failure isolation. */
export async function archiveEndedWaitsAcrossHosts(input: {
  targets: readonly EndedWaitHostTarget[]
  supportsArchive: (hostId: ExecutionHostId) => boolean
  callArchive: (
    hostId: ExecutionHostId,
    params: ArchiveEndedWaitsParams
  ) => Promise<ArchiveEndedWaitsRpcResult>
}): Promise<BulkArchiveAcrossHostsSummary> {
  const groups = groupEndedWaitsByHost(input.targets)
  if (groups.length === 0) {
    return {
      archivedCount: 0,
      preservedCount: 0,
      failedCount: 0,
      archivedIdsByHost: {},
      failedIdsByHost: {},
      unsupportedHostIds: [],
      failedHosts: []
    }
  }
  const capable: GroupedHostEndedWaits[] = []
  const unsupportedHostIds: ExecutionHostId[] = []
  for (const group of groups) {
    if (input.supportsArchive(group.hostId)) {
      capable.push(group)
    } else {
      unsupportedHostIds.push(group.hostId)
    }
  }
  const outcomes = await Promise.all(
    capable.map((group) => archiveHostChunks(group, input.callArchive))
  )
  let archivedCount = 0
  let preservedCount = 0
  let failedCount = 0
  const archivedIdsByHost: Record<string, string[]> = {}
  const failedIdsByHost: Record<string, string[]> = {}
  const failedHosts: { hostId: ExecutionHostId; error: string }[] = []
  for (const outcome of outcomes) {
    archivedCount += outcome.archivedCount
    preservedCount += outcome.preservedCount
    failedCount += outcome.failedCount
    if (outcome.succeededChunks > 0) {
      archivedIdsByHost[outcome.hostId] = outcome.archivedIds
    }
    if (outcome.failedIds.length > 0) {
      failedIdsByHost[outcome.hostId] = outcome.failedIds
    }
    if (outcome.error !== null) {
      failedHosts.push({ hostId: outcome.hostId, error: outcome.error })
    }
  }
  return {
    archivedCount,
    preservedCount,
    failedCount,
    archivedIdsByHost,
    failedIdsByHost,
    unsupportedHostIds,
    failedHosts
  }
}

/** Runtime-wired bulk archive entry point for Activity sidebar actions. */
export function archiveEndedWaitsOnRuntime(
  targets: readonly EndedWaitHostTarget[]
): Promise<BulkArchiveAcrossHostsSummary> {
  const statuses = readRuntimeStatuses()
  return archiveEndedWaitsAcrossHosts({
    targets,
    supportsArchive: (hostId) =>
      botHostHasCapability(hostId, AUTOMATION_ARCHIVE_ENDED_WAITS_RUNTIME_CAPABILITY, statuses),
    callArchive: (hostId, params) =>
      callRuntimeRpc(
        getAutomationTargetFromHostId(hostId),
        'automation.archiveEndedWaits',
        params,
        {
          timeoutMs: 15_000
        }
      )
  })
}
