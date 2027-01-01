import type { Ref } from 'react'
import { X } from 'lucide-react'
import { CommandInput } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { AgentPickerRefreshModelsButton } from '../picker-catalog/AgentPickerRefreshModelsButton'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'

export function AgentLaunchSetupSearchInput({
  entry,
  agentLabel,
  inputRef,
  autoFocus,
  disabled,
  catalogPending,
  value,
  onValueChange,
  hasGlobalSearch,
  searchPlaceholder,
  searching,
  variant = 'pill'
}: {
  entry?: AgentPickerEntry
  agentLabel: string
  inputRef?: Ref<HTMLInputElement>
  autoFocus: boolean
  disabled: boolean
  catalogPending: boolean
  value: string
  onValueChange: (value: string) => void
  hasGlobalSearch?: boolean
  searchPlaceholder?: string
  searching: boolean
  variant?: 'pill' | 'switcher'
}): React.JSX.Element {
  const t = useTranslate()
  const isSwitcher = variant === 'switcher'
  const switcherLabel = isSwitcher
    ? (searchPlaceholder ??
      t('agentPicker.searchAllModelsAndAgentsEllipsis', 'Search all models and agents…'))
    : undefined
  const ariaLabel =
    switcherLabel ??
    t(
      hasGlobalSearch ? 'agentPicker.searchAllModelsAndAgents' : 'agentPicker.searchModels',
      hasGlobalSearch ? 'Search all models and agents' : 'Search models'
    )
  const placeholder =
    switcherLabel ??
    searchPlaceholder ??
    (hasGlobalSearch
      ? t('agentPicker.searchAllModelsAndAgentsPlaceholder', 'Search all agents & models…')
      : t('agentPicker.searchAgentModels', 'Search {{agent}} models…', { agent: agentLabel }))
  return (
    <CommandInput
      ref={inputRef}
      variant={variant}
      autoFocus={autoFocus}
      disabled={disabled}
      aria-busy={catalogPending}
      value={value}
      onValueChange={onValueChange}
      aria-label={ariaLabel}
      placeholder={placeholder}
      trailing={
        isSwitcher && value ? (
          <button
            type="button"
            aria-label={t('agentPicker.clearSearch', 'Clear search')}
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              onValueChange('')
              e.currentTarget.parentElement
                ?.querySelector<HTMLInputElement>('[cmdk-input]')
                ?.focus({ preventScroll: true })
            }}
            className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-[6px] text-muted-foreground hover:bg-foreground/6 hover:text-foreground dark:hover:bg-accent/50"
          >
            <X className="size-3" />
          </button>
        ) : entry && (isSwitcher || !searching) ? (
          <AgentPickerRefreshModelsButton entry={entry} disabled={disabled} />
        ) : null
      }
    />
  )
}
