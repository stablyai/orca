import { useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '../../ui/select'
import type { AgentAccountChoice } from '@/runtime/provider-accounts/ownership/use-host-agent-accounts'

// Radix forbids empty item values; this one means "no account of its own: inherit".
const INHERIT_VALUE = '__inherit__'

/** One agent's account for a project or workspace: inherit, or a saved account on its host. */
export function AgentAccountPinSelect({
  label,
  inheritLabel,
  choices,
  value,
  disabled,
  onChange
}: {
  label: string
  inheritLabel: string
  choices: readonly AgentAccountChoice[]
  value: string | undefined
  disabled?: boolean
  onChange: (accountId: string | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const removed = Boolean(value) && !choices.some((choice) => choice.id === value)
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <span id={labelId} className="text-xs text-muted-foreground">
        {label}
      </span>
      <Select
        value={value || INHERIT_VALUE}
        disabled={disabled}
        onValueChange={(next) => onChange(next === INHERIT_VALUE ? null : next)}
      >
        <SelectTrigger size="sm" className="w-64 min-w-0" aria-labelledby={labelId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={INHERIT_VALUE}>{inheritLabel}</SelectItem>
          <SelectSeparator />
          {removed && value ? (
            // A distinct value, so choosing inherit still clears the stale pick.
            <SelectItem value={value} disabled>
              {t('accounts.pin.removedAccount', 'Removed account')}
            </SelectItem>
          ) : null}
          {choices.map((choice) => (
            <SelectItem key={choice.id} value={choice.id}>
              {choice.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
