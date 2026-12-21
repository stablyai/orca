import { useState } from 'react'
import type React from 'react'
import { ChevronDown, ChevronRight, Laptop, Server } from 'lucide-react'
import { cn } from '@/lib/class-names'
import {
  ownHosts,
  workingAgentCount,
  type HostAgent,
  type HostAgentState,
  type HostEntry
} from './hosts-model'

const STATE_DOT: Record<HostAgentState, string> = {
  working: 'bg-foreground',
  idle: 'border border-muted-foreground bg-transparent',
  blocked: 'bg-destructive'
}

const CONNECTION_LABEL = { ssh: 'SSH', tailscale: 'Tailscale' } as const

function AgentRow({ agent }: { agent: HostAgent }): React.JSX.Element {
  return (
    <div className="flex h-6 items-center gap-2 rounded-md pr-2 pl-10 text-xs text-foreground">
      <span
        role="img"
        aria-label={agent.state}
        className={cn('size-1.5 shrink-0 rounded-full', STATE_DOT[agent.state])}
      />
      <span className="truncate">{agent.name}</span>
    </div>
  )
}

function Chevron({ open }: { open: boolean }): React.JSX.Element {
  const Icon = open ? ChevronDown : ChevronRight
  return <Icon className="size-3 shrink-0 text-muted-foreground" />
}

function HostBlock({ host }: { host: HostEntry }): React.JSX.Element {
  const [open, setOpen] = useState(true)
  const HostIcon = host.connection === 'local' ? Laptop : Server
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[13px] text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <Chevron open={open} />
        <HostIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{host.name}</span>
        {host.connection === 'local' ? null : (
          <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
            {host.online ? CONNECTION_LABEL[host.connection] : 'Offline'}
          </span>
        )}
      </button>
      {open
        ? host.orgs.map((org) => (
            <div key={org.id}>
              <div className="flex h-6 items-center justify-between pr-2 pl-6 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
                <span className="truncate">{org.name}</span>
                <span className="font-normal">{workingAgentCount(org.agents)} working</span>
              </div>
              {org.agents.map((agent) => (
                <AgentRow key={agent.id} agent={agent} />
              ))}
            </div>
          ))
        : null}
    </div>
  )
}

export function HostsTree({ hosts }: { hosts: HostEntry[] }): React.JSX.Element | null {
  const visible = ownHosts(hosts)
  if (visible.length === 0) {
    return null
  }
  return (
    <section data-slot="hosts-tree" aria-label="Hosts" className="px-1 pb-2">
      <div className="px-3 pt-3 pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        Hosts
      </div>
      {visible.map((host) => (
        <HostBlock key={host.id} host={host} />
      ))}
    </section>
  )
}
