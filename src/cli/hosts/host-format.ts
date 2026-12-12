import type { HostLoadRow } from './host-load'

export type HostListEntry = {
  kind: 'local' | 'ssh' | 'environment'
  name: string
  id: string
  selector: string
  platform?: string
  machineName?: string
  connected?: boolean
  connectionStatus?: string
}

// Explicit host selectors prevent callers from using a display name on the wrong host scope.
export function formatHostList(result: { hosts: HostListEntry[] }): string {
  const kindLabel: Record<HostListEntry['kind'], string> = {
    local: 'local',
    ssh: 'ssh target',
    environment: 'orca server'
  }
  return result.hosts
    .map(
      (host) =>
        `${kindLabel[host.kind].padEnd(11)} ${host.name}${host.machineName ? ` (${host.machineName})` : ''}  ${host.platform ?? 'platform unknown'}  ${formatHostConnection(host)}  ->  ${host.selector}`
    )
    .join('\n')
}

/** What one runtime calls itself; `machineName` is absent when the runtime predates the field. */
export type HostNameResult = {
  machineName?: string
  platform?: string
}

export function formatHostName(result: HostNameResult): string {
  return `${result.machineName ?? 'unknown'}${result.platform ? ` (${result.platform})` : ''}`
}

function formatHostConnection(host: HostListEntry): string {
  if (host.kind !== 'ssh') {
    return ''
  }
  if (host.connected === undefined) {
    return `connection unknown${host.connectionStatus ? ` (${host.connectionStatus})` : ''}`
  }
  return host.connected
    ? `connected${host.connectionStatus ? ` (${host.connectionStatus})` : ''}`
    : `not connected${host.connectionStatus ? ` (${host.connectionStatus})` : ''}`
}

const GIB = 1024 ** 3

/** One aligned line per machine; a machine that could not answer says why instead of showing zeros. */
export function formatHostLoadRows(result: { hosts: HostLoadRow[] }): string {
  const header = ['HOST', 'PLATFORM', 'CPU BUSY', 'LOAD 1M', 'CORES', 'MEMORY AVAILABLE', 'AGENTS']
  const rows = result.hosts.map((row) => {
    if (!('load' in row)) {
      return [row.host.name, `${row.unavailable}: ${row.message}`]
    }
    const { platform, cpu, memory, agents } = row.load
    return [
      row.host.name,
      platform,
      cpu.busyRatio === null ? '-' : `${Math.round(cpu.busyRatio * 100)}%`,
      cpu.loadAverage1m === null ? '-' : cpu.loadAverage1m.toFixed(2),
      String(cpu.coreCount),
      `${(memory.availableBytes / GIB).toFixed(1)} of ${(memory.totalBytes / GIB).toFixed(1)} GiB`,
      `${agents.live} live, ${agents.working} working`
    ]
  })
  // A row's last cell is never padded, so a long unavailable message does not stretch the table.
  const widths = header.map((cell, column) =>
    Math.max(
      cell.length,
      ...rows.filter((row) => column < row.length - 1).map((row) => row[column].length)
    )
  )
  return [header, ...rows]
    .map((row) =>
      row
        .map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column])))
        .join('  ')
    )
    .join('\n')
}
