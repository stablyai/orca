import { ListFilter } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  DEFAULT_THREAD_ROW_DISPLAY,
  normalizeThreadGroupBy,
  type ThreadGroupBy,
  type ThreadRowDisplay
} from '#shared/settings/thread-row-display'

export function useThreadDisplay() {
  const preferences = useAppStoreKey('settings', (settings) => settings?.threadRowDisplay)
  return { ...DEFAULT_THREAD_ROW_DISPLAY, ...preferences }
}

export function useThreadGroupBy(): ThreadGroupBy {
  return useAppStoreKey('settings', (settings) => normalizeThreadGroupBy(settings?.threadGroupBy))
}

/** One checkmark row per part that `display` names; the menu stays open while choosing. */
export function RowDisplayItems({
  display,
  onChange
}: {
  display: Partial<ThreadRowDisplay>
  onChange: (patch: Partial<ThreadRowDisplay>) => void
}) {
  const t = useTranslate()
  const options = [
    ['projectBadge', t('threads.projectBadge', 'Project badge')],
    ['workspaceName', t('threads.workspaceName', 'Workspace name')],
    ['projectName', t('threads.projectName', 'Project name')],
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
  const groupBy = useThreadGroupBy()
  const label = t('threads.display', 'Thread display')
  const groupOptions = [
    ['none', t('threads.groupByNone', 'None')],
    ['project', t('threads.groupByProject', 'Project')],
    ['workspace', t('threads.groupByWorkspace', 'Workspace')]
  ] as const satisfies readonly (readonly [ThreadGroupBy, string])[]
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
        <RowDisplayItems
          display={display}
          onChange={(patch) =>
            void appStoreActions.updateSettings({ threadRowDisplay: { ...display, ...patch } })
          }
        />
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t('threads.groupBy', 'Group by')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={groupBy}
          onValueChange={(value) =>
            void appStoreActions.updateSettings({
              threadGroupBy: normalizeThreadGroupBy(value)
            })
          }
        >
          {groupOptions.map(([value, name]) => (
            <DropdownMenuRadioItem
              key={value}
              value={value}
              onSelect={(event) => event.preventDefault()}
            >
              {name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
