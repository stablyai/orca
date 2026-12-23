import { SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { DEFAULT_THREAD_ROW_DISPLAY } from '../../../../../shared/settings/thread-row-display'

export function useThreadDisplay() {
  const preferences = useAppStoreKey('settings', (settings) => settings?.threadRowDisplay)
  return { ...DEFAULT_THREAD_ROW_DISPLAY, ...preferences }
}

export function ThreadDisplayMenu() {
  const t = useTranslate()
  const display = useThreadDisplay()
  const label = t('threads.display', 'Thread display')
  const options = [
    ['projectBadge', t('threads.projectBadge', 'Project badge')],
    ['workspaceName', t('threads.workspaceName', 'Workspace name')],
    ['projectName', t('threads.projectName', 'Project name')],
    ['agentIcon', t('threads.agentIcon', 'Agent icon')],
    ['timestamp', t('threads.timestamp', 'Last activity time')],
    ['status', t('threads.status', 'Status indicator')]
  ] as const
  const kinds = [
    ['botChats', t('threads.botChats', 'Bot chats')],
    ['delegatedChats', t('threads.delegatedChats', 'Delegated chats')]
  ] as const
  const item = ([key, name]: (typeof options | typeof kinds)[number]) => (
    <DropdownMenuCheckboxItem
      key={key}
      checked={display[key]}
      onSelect={(event) => event.preventDefault()}
      onCheckedChange={(checked) =>
        void appStoreActions.updateSettings({
          threadRowDisplay: { ...display, [key]: checked === true }
        })
      }
    >
      {name}
    </DropdownMenuCheckboxItem>
  )
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost-muted" size="icon-xs" aria-label={label}>
              <SlidersHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="start" sideOffset={14}>
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        {options.map(item)}
        <DropdownMenuSeparator />
        {kinds.map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
