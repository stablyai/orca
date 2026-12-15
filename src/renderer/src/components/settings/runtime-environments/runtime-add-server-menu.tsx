import { ArrowUpRight, Cloud, Link2, Plus, TerminalSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { useRuntimeServersPage } from './runtime-servers-page-context'
<<<<<<< HEAD
import { getManagedTopodApi } from '../../../runtime/hosts/installation/managed-topod-api-availability'
=======
import { getManagedOrcadApi } from '../../../runtime/hosts/installation/managed-orcad-api-availability'
import { appStoreActions } from '@/store/actions'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32

/** Add server on the Servers row: one button whose menu holds every way to add a server. */
export function RuntimeAddServerMenu(): React.JSX.Element {
  const t = useTranslate()
  const { setDialog, addButtonRef } = useRuntimeServersPage()
<<<<<<< HEAD
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
  const canInstall = getManagedTopodApi() !== undefined
=======
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const canInstall = getManagedOrcadApi() !== undefined
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  const label = t('auto.components.settings.serverList.addServer', 'Add server')

  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={addButtonRef}
              type="button"
              variant="outline"
              size="xs"
              aria-label={label}
              className="shrink-0 @max-[17rem]/settings-section:size-6"
            >
              <Plus />
              {/* Narrow sections shorten the label to Add, then to the icon alone. */}
              <span className="@max-xs/settings-section:hidden">{label}</span>
              <span className="hidden @max-xs/settings-section:inline @max-[17rem]/settings-section:hidden">
                {t('auto.components.settings.serverList.add', 'Add')}
              </span>
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuItem onSelect={() => setDialog('add', addButtonRef.current)}>
          <Link2 />
          {t('auto.components.settings.serverList.pasteAccessLink', 'Paste access link')}
        </DropdownMenuItem>
        {canInstall ? (
          <DropdownMenuItem onSelect={() => setDialog('install')}>
            <TerminalSquare />
            {t('auto.components.settings.serverList.installViaSsh', 'Install via SSH')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          onSelect={() =>
            openSettingsTarget({
              pane: 'experimental',
              repoId: null,
              sectionId: 'ephemeral-vms'
            })
          }
        >
          <Cloud />
          {t('auto.components.settings.serverList.cloudVm', 'Cloud VM')}
          <ArrowUpRight className="ml-auto" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
