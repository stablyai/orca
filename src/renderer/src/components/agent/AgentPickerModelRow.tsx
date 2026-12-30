import { Check } from 'lucide-react'
import { CommandItem } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'

/**
 * One model row in the agent picker, for every agent: the live chat's own list and every other
 * agent's catalog list render through it, so rows, highlight and check look the same.
 */
export function AgentPickerModelRow({
  value,
  label,
  detail,
  description,
  legacy,
  current,
  disabled,
  onSelect
}: {
  value: string
  label: string
  /** Tells apart rows that share a name (one model from two providers). */
  detail?: string
  /** Secondary line such as a model's credit multiplier. */
  description?: string
  /** Marks a searched legacy model row with the shared Legacy tag. */
  legacy?: boolean
  current: boolean
  disabled?: boolean
  onSelect: () => void
}) {
  const t = useTranslate()
  return (
    <CommandItem
      value={value}
      keywords={[label, ...(detail ? [detail] : []), ...(description ? [description] : [])]}
      selection="palette"
      disabled={disabled}
      data-current={current}
      aria-current={current || undefined}
      onSelect={onSelect}
      // Keep focus in search; a pick that leaves the picker open keeps typing and Shift+Tab working.
      onMouseDown={(event) => event.preventDefault()}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={`flex min-w-0 items-baseline gap-2${description ? ' leading-4' : ''}`}
          title={detail ? `${label} ${detail}` : label}
        >
          <span className="min-w-0 truncate">{label}</span>
          {/* The name gives way first, so long shared names keep their providers apart. */}
          {detail ? (
            <span className="min-w-0 shrink-[0.2] truncate text-xs text-muted-foreground">
              {detail}
            </span>
          ) : null}
        </span>
        {description ? (
          <span
            className="min-w-0 truncate text-xs leading-4 text-muted-foreground"
            title={description}
          >
            {description}
          </span>
        ) : null}
      </span>
      {legacy ? (
        <span
          data-legacy-tag=""
          className="shrink-0 rounded-[4px] bg-foreground/7 px-[5px] py-px text-[10.5px] leading-[14px] text-muted-foreground"
        >
          {t('agentPicker.legacyTag', 'Legacy')}
        </span>
      ) : null}
      {/* Reserve the check slot so selecting a model cannot rewrap its label. */}
      <span className="flex size-3.5 shrink-0 items-center justify-center">
        {current ? <Check className="size-3.5 text-muted-foreground" /> : null}
      </span>
    </CommandItem>
  )
}
