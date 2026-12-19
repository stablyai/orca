import { Link2, Pencil, Plus, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

export type FleetNewChoice = 'createCoordinator' | 'editCoordinator' | 'pairHost'

/** Fleet header "+ New…": create a coordinator in Kubernetes, or pair any host by its link. */
export function FleetNewMenu({
  onChoose
}: {
  onChoose: (choice: FleetNewChoice) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="xs">
          <Plus />
          {t('fleet.new.button', 'New…')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem onSelect={() => onChoose('createCoordinator')}>
          <Server />
          {t('fleet.new.createCoordinator', 'Create coordinator…')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onChoose('pairHost')}>
          <Link2 />
          {t('fleet.new.pairHost', 'Pair a host…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Beside the coordinator picker: the selected coordinator was created here in Kubernetes. */
export function FleetEditCoordinatorButton({ onEdit }: { onEdit: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button type="button" variant="outline" size="xs" onClick={onEdit}>
      <Pencil />
      {t('fleet.coordinatorInstall.editButton', 'Edit coordinator…')}
    </Button>
  )
}
