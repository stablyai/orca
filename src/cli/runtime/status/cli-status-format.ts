import type { CliStatusCaller } from '#shared/orchestration/orchestration-caller-status'
import type { RuntimeHostCapacity } from '#shared/remote-runtime/session-graph/runtime-host-capacity'
import type { CliStatusResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'

export function formatCliStatus(status: CliStatusResult): string {
  return [
    ...(status.target && status.target.kind === 'environment'
      ? [`target: environment ${status.target.environment}`]
      : []),
    `appRunning: ${status.app.running}`,
    `pid: ${status.app.pid ?? 'none'}`,
    ...(status.app.restarting ? [formatRestarting(status.app.restarting)] : []),
    `desktopWindowStatus: ${status.app.desktopWindowStatus ?? 'unknown'}`,
    `runtimeState: ${status.runtime.state}`,
    `runtimeReachable: ${status.runtime.reachable}`,
    `runtimeConnectionState: ${status.runtime.connectionState ?? 'unknown'}`,
    `runtimeId: ${status.runtime.runtimeId ?? 'none'}`,
    `graphState: ${status.graph.state}`,
    ...(status.hostCapacity ? [formatHostCapacity(status.hostCapacity)] : []),
    ...(status.runtime.degradations ?? []).map((degradation) => `degraded: ${degradation.message}`),
    ...(status.caller === undefined ? [] : [`orcaSessionId: ${formatStatusCaller(status.caller)}`])
  ].join('\n')
}

function formatHostCapacity(capacity: RuntimeHostCapacity): string {
  const { cpuCores, loadAvg, memoryFreeBytes, memoryTotalBytes, activeAgentCount, sampledAt } =
    capacity
  return `capacity: ${[
    `${cpuCores} ${cpuCores === 1 ? 'core' : 'cores'}`,
    `${gigabytes(memoryFreeBytes)} / ${gigabytes(memoryTotalBytes)} GB free`,
    ...(loadAvg ? [`load ${loadAvg.map((load) => load.toFixed(2)).join(' / ')}`] : []),
    `${activeAgentCount} active ${activeAgentCount === 1 ? 'agent' : 'agents'}`,
    `sampled ${new Date(sampledAt).toISOString()}`
  ].join(', ')}`
}

function gigabytes(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1)
}

function formatStatusCaller(caller: CliStatusCaller): string {
  if ('refusal' in caller) {
    return `none (refused: ${caller.refusal.code})`
  }
  return `${caller.orcaSessionId}${caller.live ? '' : ' (not live)'}`
}

function formatRestarting(restarting: NonNullable<CliStatusResult['app']['restarting']>): string {
  const overdue = restarting.overdue ? ' (overdue: Orca may be down)' : ''
  return `restarting: ${restarting.reason} since ${restarting.since}${overdue}`
}
