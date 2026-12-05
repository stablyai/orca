import type { Ref } from 'react'
import { X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { CommandInput } from '@/components/ui/command'
import { AgentPickerRefreshModelsButton } from './AgentPickerRefreshModelsButton'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

export function AgentLaunchSetupSearchInput({
  entry,
  inputRef,
  autoFocus,
  disabled,
  catalogPending,
  value,
  onValueChange,
  ariaLabel,
  placeholder,
  global,
  searching
}: {
  entry: AgentPickerEntry
  inputRef?: Ref<HTMLInputElement>
  autoFocus: boolean
  disabled: boolean
  catalogPending: boolean
  value: string
  onValueChange: (value: string) => void
  ariaLabel: string
  placeholder: string
  global: boolean
  searching: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <CommandInput
      ref={inputRef}
      autoFocus={autoFocus}
      disabled={disabled}
      aria-busy={catalogPending}
      value={value}
      onValueChange={onValueChange}
      aria-label={ariaLabel}
      placeholder={placeholder}
      variant={global ? 'bar' : 'pill'}
      trailing={
        global && value ? (
          <button
            type="button"
            aria-label={t('agentPicker.clearSearch', 'Clear search')}
            className="grid size-5 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/6 hover:text-foreground"
            onClick={(event) => {
              // The button goes with the query, so focus returns to the field to type again.
              event.currentTarget.parentElement?.querySelector<HTMLElement>('[cmdk-input]')?.focus()
              onValueChange('')
            }}
            // cmdk takes Enter for the highlighted row; on this button it only clears.
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.stopPropagation()
              }
            }}
          >
            <X className="size-3" />
          </button>
        ) : searching ? null : (
          <AgentPickerRefreshModelsButton entry={entry} disabled={disabled} />
        )
      }
    />
  )
}
