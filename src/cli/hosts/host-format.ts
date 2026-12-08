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
  /** Owner-registered `user@host:port`; absent on hosts predating the inventory method. */
  endpoint?: string
  /** Where the target came from (`manual` or `ssh-config`); only shown for ssh-config rows. */
  source?: 'manual' | 'ssh-config'
}

// Explicit host selectors prevent callers from using a display name on the wrong host scope.
export function formatHostList(result: {
  hosts: HostListEntry[]
  sshTargetsUnknown?: boolean
  relayedWslUnknown?: string[]
}): string {
  const kindLabel: Record<HostListEntry['kind'], string> = {
    local: 'local',
    ssh: 'ssh target',
    environment: 'orca server',
    wsl: 'wsl host'
  }
  const rows = result.hosts.map((host) => {
    const endpointSuffix = host.endpoint
      ? ` (${host.endpoint}${host.source === 'ssh-config' ? ', from ~/.ssh/config' : ''})`
      : ''
    return `${kindLabel[host.kind].padEnd(11)} ${host.name}${host.machineName ? ` (${host.machineName})` : ''}${endpointSuffix}  ${host.platform ?? 'platform unknown'}  ${formatHostConnection(host)}  ->  ${host.selector}`
  })
  const sshUnknown = result.sshTargetsUnknown ? ['SSH targets could not be read'] : []
  const unknown = result.relayedWslUnknown?.length
    ? [`WSL hosts unknown (not reachable now): ${result.relayedWslUnknown.join(', ')}`]
    : []
  return [...rows, ...sshUnknown, ...unknown].join('\n')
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
