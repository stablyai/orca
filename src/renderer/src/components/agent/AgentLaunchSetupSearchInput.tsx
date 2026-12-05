import type { Ref } from 'react'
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
  searching: boolean
}): React.JSX.Element {
  return (
    <CommandInput
      ref={inputRef}
      variant="pill"
      autoFocus={autoFocus}
      disabled={disabled}
      aria-busy={catalogPending}
      value={value}
      onValueChange={onValueChange}
      aria-label={ariaLabel}
      placeholder={placeholder}
      trailing={
        searching ? null : <AgentPickerRefreshModelsButton entry={entry} disabled={disabled} />
      }
    />
  )
}
