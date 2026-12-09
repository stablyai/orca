import { Check } from 'lucide-react'
import { CommandItem } from '@/components/ui/command'
import { ModelProviderIcon } from './icons/ModelProviderIcon'
import { modelProviderPresentation } from './icons/model-provider'

/**
 * One model row in the agent picker, for every agent: the live chat's own list and every other
 * agent's catalog list render through it, so rows, highlight and check look the same.
 */
export function AgentPickerModelRow({
  value,
  label: modelLabel,
  detail,
  current,
  disabled,
  onSelect
}: {
  value: string
  label: string
  /** Tells apart rows that share a name (one model from two providers). */
  detail?: string
  current: boolean
  disabled?: boolean
  onSelect: () => void
}) {
  const { label, provider } = modelProviderPresentation(value, modelLabel)
  return (
    <CommandItem
      value={value}
      keywords={detail ? [label, detail] : [label]}
      selection="palette"
      disabled={disabled}
      data-current={current}
      aria-current={current || undefined}
      onSelect={onSelect}
      // Keep focus in search; a pick that leaves the picker open keeps typing and Shift+Tab working.
      onMouseDown={(event) => event.preventDefault()}
    >
      <ModelProviderIcon providerId={provider?.id} />
      <span
        className="flex min-w-0 flex-1 items-baseline gap-2"
        title={detail ? `${label} ${detail}` : undefined}
      >
        <span className="min-w-0 truncate">{label}</span>
        {/* The name gives way first, so long shared names keep their providers apart. */}
        {detail ? (
          <span className="min-w-0 shrink-[0.2] truncate text-xs text-muted-foreground">
            {detail}
          </span>
        ) : null}
      </span>
      {/* Reserve the check slot so selecting a model cannot rewrap its label. */}
      <span className="flex size-3.5 shrink-0 items-center justify-center">
        {current ? <Check className="size-3.5 text-muted-foreground" /> : null}
      </span>
    </CommandItem>
  )
}
