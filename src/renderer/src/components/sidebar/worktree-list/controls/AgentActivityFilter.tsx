import type { JSX } from 'react'
import { Activity } from 'lucide-react'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { optionRowClass, OptionRowValue } from './OptionRowValue'
import {
  setAgentActivityFilter,
  useAgentActivityFilter,
  type ActivityChoice
} from './agent-activity-filter'

export function AgentActivityFilter(): JSX.Element {
  const t = useTranslate()
  const selected = useAgentActivityFilter()
  const options: [ActivityChoice, string][] = [
    ['working', t('sidebar.agentFilter.working', 'Running')],
    ['needsInput', t('sidebar.agentFilter.needsInput', 'Needs input')],
    ['unread', t('sidebar.agentFilter.unread', 'Unread results')],
    ['failed', t('sidebar.agentFilter.failed', 'Failed or interrupted')],
    ['idle', t('sidebar.agentFilter.idle', 'Idle')]
  ]
  const icon = <Activity className="size-3.5" />
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {icon}
        <span className={optionRowClass(icon)}>
          <span>{t('sidebar.agentFilter.label', 'Agent activity')}</span>
          {selected.length > 0 && <OptionRowValue>{selected.length}</OptionRowValue>}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {options.map(([choice, label]) => (
          <DropdownMenuCheckboxItem
            key={choice}
            checked={selected.includes(choice)}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) =>
              setAgentActivityFilter(
                checked ? [...selected, choice] : selected.filter((value) => value !== choice)
              )
            }
          >
            {label}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!selected.length} onSelect={() => setAgentActivityFilter([])}>
          {t('sidebar.agentFilter.clear', 'Clear activity filter')}
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
