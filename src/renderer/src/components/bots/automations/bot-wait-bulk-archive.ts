// Host-scoped bulk archive for ended one-time waits across local and paired servers.
import { AUTOMATION_ARCHIVE_ENDED_WAITS_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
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
  archivedIdsByHost: Record<string, string[]>
  unsupportedHostIds: ExecutionHostId[]
  failedHosts: { hostId: ExecutionHostId; error: string }[]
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

/** Dispatches host-scoped archive RPCs with capability gating and per-host failure isolation. */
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
      archivedIdsByHost: {},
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
  const settled = await Promise.allSettled(
    capable.map(async (group) => ({
      hostId: group.hostId,
      result: await input.callArchive(group.hostId, { automationIds: group.automationIds })
    }))
  )
  let archivedCount = 0
  let preservedCount = 0
  const archivedIdsByHost: Record<string, string[]> = {}
  const failedHosts: { hostId: ExecutionHostId; error: string }[] = []
  settled.forEach((outcome, index) => {
    const group = capable[index]
    if (outcome.status === 'fulfilled') {
      const { hostId, result } = outcome.value
      archivedCount += result.archivedCount
      preservedCount += result.preservedCount
      archivedIdsByHost[hostId] = result.archivedIds
    } else if (group) {
      failedHosts.push({ hostId: group.hostId, error: errorMessage(outcome.reason) })
    }
  })
  return {
    archivedCount,
    preservedCount,
    archivedIdsByHost,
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
