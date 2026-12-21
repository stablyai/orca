export type HostAgentState = 'working' | 'idle' | 'blocked'

export type HostAgent = {
  id: string
  name: string
  state: HostAgentState
}

export type HostOrg = {
  id: string
  name: string
  agents: HostAgent[]
}

export type HostEntry = {
  id: string
  name: string
  connection: 'local' | 'ssh' | 'tailscale'
  online: boolean
  owner: 'self' | 'other'
  orgs: HostOrg[]
}

// Stage 1: nobody reaches another person's engine or database, so foreign hosts are never listed.
export function ownHosts(hosts: HostEntry[]): HostEntry[] {
  return hosts.filter((host) => host.owner === 'self')
}

export function workingAgentCount(agents: HostAgent[]): number {
  return agents.filter((agent) => agent.state === 'working').length
}
