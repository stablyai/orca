import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type {
  MemorySnapshot,
  UsageValues,
  WorktreeMemory
} from '../../shared/diagnostics/process-stats-types'

export function formatMemorySnapshot(snapshot: RpcResultByMethod['diagnostics.memory']): string {
  const topWorktrees = [...snapshot.worktrees].sort((a, b) => b.memory - a.memory).slice(0, 10)
  const hostAvailable = snapshot.host.availableMemory ?? snapshot.host.freeMemory
  const hostAvailableSource = snapshot.host.availableMemorySource ?? 'free-memory'
  const lines = [
    `collectedAt: ${new Date(snapshot.collectedAt).toISOString()}`,
    `totalMemory: ${formatByteCount(snapshot.totalMemory)}`,
    `processMemoryMetric: ${formatProcessMemoryMetric(snapshot.processMemoryMetric)}`,
    ...formatCommitLines(snapshot),
    `totalCpu: ${formatCpu(snapshot.totalCpu)}`,
    ...formatHostCpuLine(snapshot.host),
    ...formatContainerCpuLine(snapshot.host),
    [
      `hostUsed: ${formatByteCount(snapshot.host.usedMemory)}`,
      `/ ${formatByteCount(snapshot.host.totalMemory)}`,
      `(${snapshot.host.memoryUsagePercent.toFixed(1)}%)`
    ].join(' '),
    [`hostAvailable: ${formatByteCount(hostAvailable)}`, `(${hostAvailableSource})`].join(' '),
    [
      `app: ${formatByteCount(snapshot.app.memory)}`,
      `(main ${formatByteCount(snapshot.app.main.memory)},`,
      `renderer ${formatByteCount(snapshot.app.renderer.memory)},`,
      `other ${formatByteCount(snapshot.app.other.memory)})`
    ].join(' '),
    ...(snapshot.browserProcesses
      ? [`browserProcesses: ${formatByteCount(snapshot.browserProcesses.memory)}`]
      : []),
    ...(snapshot.agentProcesses
      ? [`agentProcesses: ${formatByteCount(snapshot.agentProcesses.memory)}`]
      : []),
    ...(snapshot.teammates
      ? [`teammates: ${formatByteCount(snapshot.teammates.reduce((sum, t) => sum + t.memory, 0))}`]
      : []),
    `worktrees: ${snapshot.worktrees.length}`
  ]

  if (snapshot.teammates) {
    lines.push('', 'Teammates:')
    for (const teammate of snapshot.teammates) {
      lines.push(formatUsageLine(teammate.name, teammate, teammate.sessions.length))
    }
  }

  if (topWorktrees.length === 0) {
    lines.push('topWorktrees: none')
    return lines.join('\n')
  }

  lines.push('', 'Top worktrees:')
  for (const worktree of topWorktrees) {
    lines.push(formatWorktreeMemoryLine(worktree))
  }
  if (snapshot.worktrees.length > topWorktrees.length) {
    const more = snapshot.worktrees.length - topWorktrees.length
    lines.push(`... ${more} more worktree${more === 1 ? '' : 's'}`)
  }
  return lines.join('\n')
}

/** A usable percent is a finite, non-negative number; anything else prints unavailable. */
function isUsablePercent(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

// Absent (old host) omits the line; measured null or an unusable value means unavailable.
function formatHostCpuLine(host: RpcResultByMethod['diagnostics.memory']['host']): string[] {
  const cpu = host.cpuUsagePercent
  if (cpu === undefined) {
    return []
  }
  return [`hostCpu: ${isUsablePercent(cpu) ? formatCpu(cpu) : 'unavailable'}`]
}

// Omitted outside a Linux container; null inside one means unmeasurable, never 0.
function formatContainerCpuLine(host: RpcResultByMethod['diagnostics.memory']['host']): string[] {
  const usage = host.containerCpuUsagePercent
  if (usage === undefined) {
    return []
  }
  if (!isUsablePercent(usage)) {
    return ['containerCpu: unavailable']
  }
  const limit = host.containerCpuLimitCores
  const basis = host.containerCpuLimitBasis
  const details = [
    ...(typeof limit === 'number' && Number.isFinite(limit) && limit > 0
      ? [`${limit} ${limit === 1 ? 'core' : 'cores'}`]
      : []),
    ...(basis === undefined ? [] : [basis])
  ]
  // Positive usage below the 0.1% display floor stays visible as <0.1%, never 0.0%.
  const displayed = usage > 0 && usage < 0.1 ? '<0.1%' : formatCpu(usage)
  return [`containerCpu: ${displayed}${details.length === 0 ? '' : ` (${details.join(', ')})`}`]
}

function formatWorktreeMemoryLine(worktree: WorktreeMemory): string {
  return formatUsageLine(worktree.worktreeName, worktree, worktree.sessions.length)
}

function formatUsageLine(name: string, usage: UsageValues, sessionCount: number): string {
  return [
    `- ${name}`,
    `${formatByteCount(usage.memory)}`,
    ...(usage.privateMemory === undefined
      ? []
      : [`${formatByteCount(usage.privateMemory)} committed`]),
    `${formatCpu(usage.cpu)}`,
    `${sessionCount} session${sessionCount === 1 ? '' : 's'}`
  ].join('  ')
}

// Missing commit fields mean unknown usage, not zero.
function formatCommitLines(snapshot: RpcResultByMethod['diagnostics.memory']): string[] {
  if (typeof snapshot.totalPrivateMemory !== 'number') {
    return []
  }
  return [
    `totalPrivateMemory: ${formatByteCount(snapshot.totalPrivateMemory)}`,
    `processCommitMetric: ${formatProcessCommitMetric(snapshot.processCommitMetric)}`
  ]
}

function formatProcessCommitMetric(metric: MemorySnapshot['processCommitMetric']): string {
  return metric === 'private-bytes'
    ? 'summed private bytes; committed memory, counted whether resident or paged out'
    : `summed ${metric ?? 'unknown'}`
}

function formatCpu(cpu: number): string {
  return `${cpu.toFixed(1)}%`
}

function formatProcessMemoryMetric(
  metric: MemorySnapshot['processMemoryMetric'] | undefined
): string {
  if (metric === 'footprint') {
    return 'summed memory footprint (Activity Monitor); includes graphics memory'
  }
  return metric === 'working-set'
    ? 'summed working set; shared pages may repeat'
    : 'summed RSS; shared or aliased pages may repeat'
}

function formatByteCount(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B'
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unitIndex = 0
  while (Math.round(value) >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  const tenths = value.toFixed(1)
  const formatted = unitIndex === 0 || Number(tenths) >= 10 ? value.toFixed(0) : tenths
  return `${formatted} ${units[unitIndex]}`
}
