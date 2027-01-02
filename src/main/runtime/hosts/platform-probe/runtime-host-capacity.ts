import { availableParallelism, cpus, freemem, loadavg, totalmem } from 'node:os'
import { isLocalHookConnectionId } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { isFreshNonDoneAgentStatus } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeHostCapacity } from '#shared/remote-runtime/session-graph/runtime-host-capacity'

export type HostCapacityDeps = {
  platform: NodeJS.Platform
  cpuCores: () => number
  loadavg: () => number[]
  totalmem: () => number
  freemem: () => number
  now: () => number
}

const HOST_DEPS: HostCapacityDeps = {
  platform: process.platform,
  cpuCores: () =>
    typeof availableParallelism === 'function' ? availableParallelism() : cpus().length,
  loadavg,
  totalmem,
  freemem,
  now: Date.now
}

/** In-process reads only: status.get must never wait on a subprocess. */
export function readRuntimeHostCapacity(
  activeAgentCount: number,
  deps: Partial<HostCapacityDeps> = {}
): RuntimeHostCapacity {
  const host = { ...HOST_DEPS, ...deps }
  const memoryTotalBytes = wholeNumber(host.totalmem())
  return {
    cpuCores: Math.max(1, wholeNumber(host.cpuCores())),
    // Windows always reports [0, 0, 0], which would read as an idle host.
    loadAvg: host.platform === 'win32' ? null : loadAverages(host.loadavg()),
    memoryTotalBytes,
    memoryFreeBytes: Math.min(memoryTotalBytes, wholeNumber(host.freemem())),
    activeAgentCount: wholeNumber(activeAgentCount),
    sampledAt: host.now()
  }
}

/** Panes whose agent runs on this machine and is not done, by the freshness rule the sidebar uses. */
export function countActiveHostAgents(
  rows: readonly AgentStatusIpcPayload[],
  now = Date.now()
): number {
  const panes = new Set<string>()
  for (const row of rows) {
    if (
      !row.providerSessionOnly &&
      // A held chat has no agent process; terminal rows leave this unset.
      row.structuredHost !== 'held' &&
      isLocalHookConnectionId(row.connectionId) &&
      isFreshNonDoneAgentStatus(
        {
          ...row,
          updatedAt: row.receivedAt,
          ...(row.structuredHost === 'owned' ? { structuredHostOwned: true as const } : {})
        },
        now
      )
    ) {
      panes.add(row.paneKey)
    }
  }
  return panes.size
}

function loadAverages(values: number[]): RuntimeHostCapacity['loadAvg'] {
  const [one, five, fifteen] = values
  return [one, five, fifteen].every(Number.isFinite)
    ? [twoDecimals(one), twoDecimals(five), twoDecimals(fifteen)]
    : null
}

function twoDecimals(value: number): number {
  return Math.round(Math.max(0, value) * 100) / 100
}

function wholeNumber(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}
