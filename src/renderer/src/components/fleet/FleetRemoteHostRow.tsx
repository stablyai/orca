import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { FleetWorkerEntry } from '../../../../shared/orchestration/fleet-dashboard/fleet-worker-groups'
import type { FleetActions } from './use-fleet-actions'
import { FLEET_STATE_DOT } from './FleetWorkerRow'
import { FleetComputerUseBadge } from './FleetComputerUseBadge'
import { FleetHostRemoveMenuItem } from './FleetHostRemoveDialog'

/** A paired server that is a remote host only: no worker rows, and the way to make it a worker. */
export function FleetRemoteHostRow({
  entry,
  actions
}: {
  entry: FleetWorkerEntry
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const { host } = entry
  return (
    <li
      className="flex items-center gap-2 rounded-md border border-border/60 px-2 py-1.5 text-xs"
      data-fleet-remote-host={host.environmentId}
    >
      <span
        className={cn(
          'ml-5 size-2 shrink-0 rounded-full',
          FLEET_STATE_DOT[host.leaseState ?? ''] ?? 'bg-muted-foreground/50'
        )}
        aria-hidden
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{host.name}</span>
        <span className="block truncate text-muted-foreground">
          {t('fleet.role.remoteLine', 'Remote host · not a fleet worker')}
        </span>
      </span>
      <FleetComputerUseBadge host={host} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('fleet.role.actions', 'Host actions for {{name}}', { name: host.name })}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => actions.askUseAsWorker(host)}>
            {t('fleet.role.use', 'Use as fleet worker…')}
          </DropdownMenuItem>
          <FleetHostRemoveMenuItem host={host} actions={actions} />
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}
