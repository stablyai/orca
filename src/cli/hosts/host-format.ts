import type { NewWorkPauseStatus, NewWorkResumeResult } from '#shared/settings/new-work-pause'

export type HostListEntry = {
  kind: 'local' | 'ssh' | 'environment' | 'wsl'
  name: string
  id: string
  selector: string
  platform?: string
  machineName?: string
  connected?: boolean
  connectionStatus?: string
  /** A relayed WSL host's state on the computer it runs on (relayed-wsl-host-list.ts). */
  state?: string
}

// Explicit host selectors prevent callers from using a display name on the wrong host scope.
export function formatHostList(result: {
  hosts: HostListEntry[]
  relayedWslUnknown?: string[]
}): string {
  const kindLabel: Record<HostListEntry['kind'], string> = {
    local: 'local',
    ssh: 'ssh target',
    environment: 'orca server',
    wsl: 'wsl host'
  }
  const rows = result.hosts.map(
    (host) =>
      `${kindLabel[host.kind].padEnd(11)} ${host.name}${host.machineName ? ` (${host.machineName})` : ''}  ${host.platform ?? 'platform unknown'}  ${formatHostConnection(host)}  ->  ${host.selector}`
  )
  const unknown = result.relayedWslUnknown?.length
    ? [`WSL hosts unknown (not reachable now): ${result.relayedWslUnknown.join(', ')}`]
    : []
  return [...rows, ...unknown].join('\n')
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
  if (host.kind === 'wsl') {
    // Only the computer it runs on starts a stopped WSL host.
    if (host.state === 'stopped') {
      return 'stopped (start it on that computer)'
    }
    // Its machine stopped it idle; a call that names it is a person's and wakes it.
    return host.state === 'idle' ? 'idle (a call to it wakes it)' : (host.state ?? '')
  }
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

export function formatNewWorkPause(status: NewWorkPauseStatus, server?: string): string {
  const list = (title: string, rows: string[]) =>
    rows.length ? [title, ...rows.map((row) => `  ${row}`)] : []
  return [
    status.pausedAt === null
      ? 'New work: allowed'
      : `New work: paused since ${new Date(status.pausedAt).toLocaleString()}. Lift it with \`orca host resume${server ? ` ${server}` : ''}\`.`,
    ...(status.running.length ? list('Still running:', status.running) : ['Still running: none']),
    ...list('Could not be counted, so check it yourself:', status.unknown),
    ...list(
      'Held automations:',
      status.heldAutomations.map(
        (row) => `${row.name}, due ${new Date(row.dueAt).toLocaleString()}`
      )
    )
  ].join('\n')
}

export function formatNewWorkResume({ pausedAt, happened }: NewWorkResumeResult): string {
  return pausedAt === null
    ? 'New work was not paused.'
    : ['New work is allowed again.', ...(happened.length ? happened : ['No new work came.'])].join(
        '\n'
      )
}
