import { Check } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { AgentSettingsMenuItem } from './AgentSettingsMenuItem'
import type { AgentPickerChoice } from './agent-picker-search-rows'

/** Concise dropdown body when no usable agents exist on the target host. */
export function AgentLaunchPickerEmptyMenu({
  blankTerminal,
  choices,
  disabled,
  emptyMessage,
  onClose,
  onOpenAgentSettings
}: {
  blankTerminal?: AgentPickerChoice
  choices?: readonly AgentPickerChoice[]
  disabled?: boolean
  emptyMessage?: string
  onClose: () => void
  onOpenAgentSettings?: () => void
}) {
  const t = useTranslate()
  const emptyChoices = [...(blankTerminal ? [blankTerminal] : []), ...(choices ?? [])]
  return (
    <div data-agent-launch-picker="true" data-agent-launch-picker-empty="true">
      {emptyChoices.map((choice) => (
        <DropdownMenuItem key={choice.id} disabled={disabled} onSelect={choice.onSelect}>
          {choice.icon}
          <span className="min-w-0 flex-1 truncate">{choice.label}</span>
          {choice.checked ? (
            <Check className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
          ) : null}
        </DropdownMenuItem>
      ))}
      {emptyChoices.length > 0 ? <DropdownMenuSeparator /> : null}
      <DropdownMenuItem disabled>
        <span className="font-normal text-muted-foreground">
          {emptyMessage ??
            t('auto.components.tab.bar.QuickLaunchButton.e518f544b1', 'No agents detected')}
        </span>
      </DropdownMenuItem>
      {onOpenAgentSettings ? (
        <AgentSettingsMenuItem
          onSelect={() => {
            onClose()
            onOpenAgentSettings()
          }}
        />
      ) : null}
    </div>
  )
}
