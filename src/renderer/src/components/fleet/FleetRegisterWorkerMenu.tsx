import { ChevronDown, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkerJoinDialogs } from './worker-join/worker-join-dialog-state'

/** Register a worker with the selected coordinator: a VM or machine joins with a one-time link,
 *  a Kubernetes pool deploys from its archive; both reuse the worker-join dialogs. */
export function FleetRegisterWorkerMenu({
  dialogs
}: {
  dialogs: WorkerJoinDialogs
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline">
          <Plus className="size-3.5" />
          {t('fleet.register.title', 'Register worker')}
          <ChevronDown className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuItem onSelect={() => dialogs.open({ kind: 'link' })}>
          <span className="flex flex-col">
            <span>{t('fleet.register.machine', 'VM or machine…')}</span>
            <span className="text-xs text-muted-foreground">
              {t(
                'fleet.register.machineHint',
                'A one-time join link: run `orca join` on the machine.'
              )}
            </span>
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => dialogs.open({ kind: 'pool' })}>
          <span className="flex flex-col">
            <span>{t('fleet.register.kubernetes', 'Kubernetes pool…')}</span>
            <span className="text-xs text-muted-foreground">
              {t(
                'fleet.register.kubernetesHint',
                'A joinable pool: copy its details or download the Helm chart with its join Secret.'
              )}
            </span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
