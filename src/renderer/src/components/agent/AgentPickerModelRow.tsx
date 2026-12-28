import { Check, Eye, EyeOff } from 'lucide-react'
import { CommandItem } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'

/** Eye toggle shared by model lists and cross-agent search results. */
export function AgentPickerModelVisibilityButton({
  hidden,
  onToggleHidden
}: {
  hidden?: boolean
  onToggleHidden: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      aria-label={
        hidden ? t('agentPicker.showModel', 'Show model') : t('agentPicker.hideModel', 'Hide model')
      }
      title={
        hidden ? t('agentPicker.showModel', 'Show model') : t('agentPicker.hideModel', 'Hide model')
      }
      data-model-visibility-toggle=""
      className={`flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/7 hover:text-foreground ${
        hidden ? '' : 'opacity-0 group-hover/model-row:opacity-100 focus-visible:opacity-100'
      }`}
      onMouseDown={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onKeyDown={(event) => {
        // Keep Enter/Space on the eye from selecting the surrounding model row.
        if (event.key === 'Enter' || event.key === ' ') {
          event.stopPropagation()
        }
      }}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onToggleHidden()
      }}
    >
      {hidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
    </button>
  )
}

/**
 * One model row in the agent picker, for every agent: the live chat's own list and every other
 * agent's catalog list render through it, so rows, highlight and check look the same.
 */
export function AgentPickerModelRow({
  value,
  label,
  detail,
  legacy,
  current,
  disabled,
  hidden,
  onToggleHidden,
  onSelect
}: {
  value: string
  label: string
  /** Tells apart rows that share a name (one model from two providers). */
  detail?: string
  /** Marks a searched legacy model row with the shared Legacy tag. */
  legacy?: boolean
  current: boolean
  disabled?: boolean
  /** Hidden from browsing; listed only by a matching search or while current. */
  hidden?: boolean
  /** Present when the row can be hidden or shown. */
  onToggleHidden?: () => void
  onSelect: () => void
}) {
  const t = useTranslate()
  return (
    <CommandItem
      value={value}
      keywords={detail ? [label, detail] : [label]}
      selection="palette"
      disabled={disabled}
      data-current={current}
      aria-current={current || undefined}
      className="group/model-row"
      onSelect={onSelect}
      // Keep focus in search; a pick that leaves the picker open keeps typing and Shift+Tab working.
      onMouseDown={(event) => event.preventDefault()}
    >
      <span
        className="flex min-w-0 flex-1 items-baseline gap-2"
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
      {onToggleHidden ? (
        <AgentPickerModelVisibilityButton hidden={hidden} onToggleHidden={onToggleHidden} />
      ) : null}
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
