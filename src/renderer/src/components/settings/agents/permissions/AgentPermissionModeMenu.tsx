import { ChevronDown } from 'lucide-react'
import type { AgentPermissionMode } from '../../../../../../shared/agent-launch/permissions/tui-agent-permissions'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'
import {
  AgentPermissionChoiceItems,
  AgentPermissionChoiceName,
  useFullAccessOrOwnMenu
} from '../../../agent/launch-settings/AgentPermissionChoiceItems'
import { agentPermissionModeChoice } from './agent-permission-mode-label'

/** Legacy hosts keep their launch modes; only the menu uses the shared choice vocabulary. */
export function AgentPermissionModeMenu({
  mode,
  label,
  autoAvailable,
  autoDisabled,
  onChange
}: {
  mode: AgentPermissionMode
  label: string
  autoAvailable: boolean
  autoDisabled?: boolean
  onChange: (mode: Exclude<AgentPermissionMode, 'mixed'>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const ownLabel = t('settings.agents.permissionEachOwn', "Each agent's own settings")
  const choice = mode === 'mixed' ? '' : agentPermissionModeChoice(mode)
  const menu = useFullAccessOrOwnMenu(choice)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={label}
          className="min-w-0 max-w-full"
        >
          {choice === '' ? (
            <span className="truncate">{t('settings.agents.permissionMixed', 'Mixed')}</span>
          ) : (
            <AgentPermissionChoiceName choice={choice} ownLabel={ownLabel} truncate />
          )}
          <ChevronDown className="size-3 shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={8}
        className="w-72 max-w-(--radix-dropdown-menu-content-available-width)"
      >
        <DropdownMenuRadioGroup aria-label={label} value={menu.value}>
          {autoAvailable ? (
            <AgentPermissionChoiceItems
              choices={['auto']}
              ownLabel={ownLabel}
              chatOwnSupported={false}
              disabled={autoDisabled}
              onSelect={() => onChange('auto')}
            />
          ) : null}
          <AgentPermissionChoiceItems
            choices={menu.choices}
            ownLabel={ownLabel}
            chatOwnSupported={false}
            onSelect={(next) =>
              next === 'ask' ? undefined : onChange(next === 'own' ? 'manual' : 'yolo')
            }
          />
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
