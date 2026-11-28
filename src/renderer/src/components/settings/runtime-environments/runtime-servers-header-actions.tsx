import { useRef } from 'react'
import { ArrowUpRight, ChevronDown, Cloud, Link2, Plus, TerminalSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { Button } from '../../ui/button'
import { ButtonGroup } from '../../ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { useRuntimeServersPage } from './runtime-servers-page-context'
import { getManagedOrcadApi } from '../../../runtime/hosts/installation/managed-orcad-api-availability'

function AddServerMenuItem({
  icon,
  label,
  description,
  trailing,
  onSelect
}: {
  icon: React.ReactNode
  label: string
  description: string
  trailing?: React.ReactNode
  onSelect: () => void
}): React.JSX.Element {
  return (
    <DropdownMenuItem className="items-start" onSelect={onSelect}>
      <span className="mt-0.5">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1">
          {label}
          {trailing}
        </span>
        <span className="block text-2xs text-muted-foreground">{description}</span>
      </span>
    </DropdownMenuItem>
  )
}

/** The section header's only action: Add server, with its other ways to add in a menu. */
export function RuntimeServersHeaderActions(): React.JSX.Element {
  const t = useTranslate()
  const { setDialog, addButtonRef } = useRuntimeServersPage()
  const addMenuTriggerRef = useRef<HTMLButtonElement>(null)
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
  const canInstall = getManagedOrcadApi() !== undefined

  return (
    <ButtonGroup>
      <Button
        ref={addButtonRef}
        type="button"
        variant="outline"
        size="responsive-sm"
        onClick={(event) => setDialog('add', event.currentTarget)}
      >
        <Plus className="size-4 @max-xs/settings-section:size-3" />
        {t('auto.components.settings.serverList.addServer', 'Add server')}
      </Button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={addMenuTriggerRef}
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={t(
              'auto.components.settings.serverList.moreWaysToAdd',
              'More ways to add a server'
            )}
          >
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-1rem)]">
          <AddServerMenuItem
            icon={<Link2 />}
            label={t('auto.components.settings.serverList.pasteAccessLink', 'Paste access link')}
            description={t(
              'auto.components.settings.serverList.pasteAccessLinkHelp',
              'Pair with Orca already running on another machine.'
            )}
            onSelect={() => setDialog('add', addMenuTriggerRef.current)}
          />
          {canInstall ? (
            <AddServerMenuItem
              icon={<TerminalSquare />}
              label={t('auto.components.settings.serverList.installViaSsh', 'Install via SSH')}
              description={t(
                'auto.components.settings.managedServers.description',
                'Orca installs itself on an empty SSH host and keeps itself up to date.'
              )}
              onSelect={() => setDialog('install')}
            />
          ) : null}
          <AddServerMenuItem
            icon={<Cloud />}
            label={t('auto.components.settings.serverList.cloudVm', 'Cloud VM')}
            trailing={<ArrowUpRight className="ml-auto" />}
            description={t(
              'auto.components.settings.serverList.cloudVmHelp',
              'Created per workspace from an environment recipe.'
            )}
            onSelect={() =>
              openSettingsTarget({
                pane: 'experimental',
                repoId: null,
                sectionId: 'ephemeral-vms'
              })
            }
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  )
}
