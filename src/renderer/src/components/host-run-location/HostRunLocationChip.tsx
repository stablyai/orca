import { Container, Cpu, Laptop, Network, Server, SquareTerminal } from 'lucide-react'
import { useAppStore } from '@/store'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { revealFleetHost } from '../status-bar/host-usage/reveal-fleet-host'
import { useHostRunLocation, type HostRunLocationView } from './use-host-run-location'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type {
  HostRunLocation,
  HostRunLocationKind
} from '../../../../shared/execution-host/host-run-location'
import type { HostTrustTier } from '../../../../shared/orchestration/hosts/host-registry-contract'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { fleetTrustChoice } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'

const KIND_ICONS: Record<HostRunLocationKind, typeof Laptop> = {
  local: Laptop,
  coordinator: Network,
  paired: Server,
  vm: Cpu,
  pod: Container,
  ssh: SquareTerminal
}

export function hostRunKindLabel(kind: HostRunLocationKind, t: Translate): string {
  switch (kind) {
    case 'local':
      return t('hostRunLocation.kind.local', 'This computer')
    case 'coordinator':
      return t('hostRunLocation.kind.coordinator', 'Coordinator')
    case 'paired':
      return t('hostRunLocation.kind.paired', 'Paired host')
    case 'vm':
      return t('hostRunLocation.kind.vm', 'Virtual machine')
    case 'pod':
      return t('hostRunLocation.kind.pod', 'Ephemeral pod')
    case 'ssh':
      return t('hostRunLocation.kind.ssh', 'SSH host')
  }
}

function trustLabel(trust: HostTrustTier, t: Translate): string {
  return fleetTrustChoice(t, trust).label
}

/** Where a click takes the user: the coordinator's Fleet, scrolled to this host's card. */
function fleetDestination(
  view: HostRunLocationView
): { target: RuntimeClientTarget; hostId: string | null } | null {
  if (view.registry) {
    return { target: view.registry.coordinator, hostId: view.registry.environmentId }
  }
  const { location } = view
  if (location.kind !== 'coordinator') {
    return null
  }
  const parsed = parseExecutionHostId(location.hostId)
  return parsed?.kind === 'runtime'
    ? { target: { kind: 'environment', environmentId: parsed.environmentId }, hostId: null }
    : { target: { kind: 'local' }, hostId: null }
}

function isThisComputer(location: HostRunLocation): boolean {
  return location.hostId === LOCAL_EXECUTION_HOST_ID
}

function chipText(location: HostRunLocation, t: Translate): string {
  if (!isThisComputer(location)) {
    return location.name
  }
  // Coordinator is implied for this computer; the tooltip's kind line still names it.
  return hostRunKindLabel('local', t)
}

/** Where a tab runs: icon per kind plus the host's name; this computer reads muted. */
export function HostRunLocationChip({
  hostId,
  className
}: {
  hostId: ExecutionHostId
  className?: string
}): React.JSX.Element {
  return <HostRunLocationChipView view={useHostRunLocation(hostId, true)} className={className} />
}

export function HostRunLocationChipView({
  view,
  className
}: {
  view: HostRunLocationView
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const openFleetPage = useAppStore((s) => s.openFleetPage)
  const { location } = view
  const Icon = KIND_ICONS[location.kind]
  const destination = fleetDestination(view)
  const local = isThisComputer(location)
  const lines = [
    t('hostRunLocation.runsOn', 'Runs on {{name}}', { name: location.name }),
    t('hostRunLocation.kindLine', 'Kind: {{kind}}', { kind: hostRunKindLabel(location.kind, t) }),
    location.pool ? t('hostRunLocation.poolLine', 'Pool: {{pool}}', { pool: location.pool }) : null,
    location.trust
      ? t('hostRunLocation.signInLine', 'Agents sign in with: {{trust}}', {
          trust: trustLabel(location.trust, t)
        })
      : null,
    destination ? t('hostRunLocation.openInFleet', 'Click to show it in Fleet') : null
  ].filter((line): line is string => line !== null)
  const text = chipText(location, t)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-host-run-location={location.kind}
          aria-label={lines.slice(0, 2).join('. ')}
          aria-disabled={!destination}
          onClick={(event) => {
            event.stopPropagation()
            if (!destination) {
              return
            }
            openFleetPage({ target: destination.target })
            if (destination.hostId) {
              revealFleetHost(destination.hostId)
            }
          }}
          className={cn(
            'flex h-5 max-w-48 shrink-0 items-center gap-1 rounded-sm px-1.5 text-[11px] leading-none',
            local
              ? 'text-muted-foreground/80'
              : 'border border-border/70 bg-muted/40 text-foreground',
            destination ? 'cursor-pointer hover:bg-accent/50' : 'cursor-default',
            className
          )}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <Icon className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{text}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        <div className="flex flex-col gap-0.5">
          {lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
