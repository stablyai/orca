import type {
  MemorySnapshot,
  UsageValues,
  WorktreeMemory
} from '../../shared/diagnostics/process-stats-types'

export function formatMemorySnapshot(snapshot: MemorySnapshot): string {
  const topWorktrees = [...snapshot.worktrees].sort((a, b) => b.memory - a.memory).slice(0, 10)
  const hostAvailable = snapshot.host.availableMemory ?? snapshot.host.freeMemory
  const hostAvailableSource = snapshot.host.availableMemorySource ?? 'free-memory'
  const lines = [
    `collectedAt: ${new Date(snapshot.collectedAt).toISOString()}`,
    `totalMemory: ${formatByteCount(snapshot.totalMemory)}`,
    `processMemoryMetric: ${formatProcessMemoryMetric(snapshot.processMemoryMetric)}`,
    ...formatCommitLines(snapshot),
    `totalCpu: ${formatCpu(snapshot.totalCpu)}`,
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
    ...(snapshot.terminalRegistryIncomplete
      ? ['terminalRegistry: incomplete (retained terminal usage may be missing)']
      : []),
    ...(snapshot.unattributedTerminalCount
      ? [`unattributedTerminals: ${snapshot.unattributedTerminalCount} (PID unknown)`]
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
function formatCommitLines(snapshot: MemorySnapshot): string[] {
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

function formatProcessMemoryMetric(metric: MemorySnapshot['processMemoryMetric']): string {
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
