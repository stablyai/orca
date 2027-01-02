import { ListFilter } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  DEFAULT_THREAD_ROW_DISPLAY,
  type ThreadRowDisplay
} from '#shared/settings/thread-row-display'

function normalizeThreadDisplay(preferences?: Partial<ThreadRowDisplay>): ThreadRowDisplay {
  return { ...DEFAULT_THREAD_ROW_DISPLAY, ...preferences }
}

let pendingThreadDisplay = Promise.resolve()

function enqueueThreadDisplay(patch: Partial<ThreadRowDisplay>): void {
  pendingThreadDisplay = pendingThreadDisplay
    .then(async () => {
      const { settings } = useAppStore.getState()
      await appStoreActions.updateSettingsOrThrow({
        threadRowDisplay: normalizeThreadDisplay({ ...settings?.threadRowDisplay, ...patch })
      })
    })
    .catch((error: unknown) => {
      console.error('Failed to update thread display settings:', error)
    })
}

export function useThreadDisplay(): ThreadRowDisplay {
  const preferences = useAppStoreKey('settings', (settings) => settings?.threadRowDisplay)
  return normalizeThreadDisplay(preferences)
}

/** One checkmark row per part that `display` names; the menu stays open while choosing. */
export function RowDisplayItems({
  display,
  onChange
}: {
  display: Partial<ThreadRowDisplay & { host: boolean }>
  onChange: (patch: Partial<ThreadRowDisplay & { host: boolean }>) => void
}) {
  const t = useTranslate()
  const options = [
    ['projectBadge', t('threads.projectBadge', 'Project badge')],
    ['workspaceName', t('threads.workspaceName', 'Workspace name')],
    ['projectName', t('threads.projectName', 'Project name')],
    ['host', t('threads.showHost', 'Host')],
    ['agentIcon', t('threads.agentIcon', 'Agent icon')],
    ['timestamp', t('threads.timestamp', 'Last activity time')],
    ['status', t('threads.status', 'Status indicator')]
  ] as const
  return options
    .filter(([key]) => display[key] !== undefined)
    .map(([key, name]) => (
      <DropdownMenuCheckboxItem
        key={key}
        checked={display[key]}
        onSelect={(event) => event.preventDefault()}
        onCheckedChange={(checked) => onChange({ [key]: checked === true })}
      >
        {name}
      </DropdownMenuCheckboxItem>
    ))
}

export function ThreadDisplayMenu() {
  const t = useTranslate()
  const display = useThreadDisplay()
  const label = t('threads.display', 'Thread display')
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost-muted" size="icon-xs" aria-label={label}>
              <ListFilter className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="start" sideOffset={14}>
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <RowDisplayItems display={display} onChange={enqueueThreadDisplay} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
