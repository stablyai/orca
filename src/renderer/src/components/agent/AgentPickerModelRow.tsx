import { Check, Pin } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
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
  legacy,
  pinned,
  drag,
  onTogglePin,
  current,
  disabled,
  onSelect
}: {
  value: string
  label: string
  /** Tells apart rows that share a name (one model from two providers). */
  detail?: string
  /** Marks a searched legacy model row with the shared Legacy tag. */
  legacy?: boolean
  pinned?: boolean
  drag?: React.HTMLAttributes<HTMLDivElement>
  onTogglePin?: () => void
  current: boolean
  disabled?: boolean
  onSelect: () => void
}) {
  const t = useTranslate()
  const action = pinned ? t('agentPicker.unpinModel', 'Unpin') : t('agentPicker.pinModel', 'Pin')
  return (
    <CommandItem
      {...(disabled ? undefined : drag)}
      className={cn('group/model relative', drag && !disabled && 'cursor-grab')}
      aria-description={onTogglePin ? action : undefined}
      aria-keyshortcuts={onTogglePin ? 'Shift+F10' : undefined}
      value={value}
      keywords={detail ? [label, detail] : [label]}
      selection="palette"
      disabled={disabled}
      data-current={current}
      aria-current={current || undefined}
      onSelect={onSelect}
      // Keep focus in search; a pick that leaves the picker open keeps typing and Shift+Tab working.
      onMouseDown={(event) => {
        if (!drag || event.button !== 0) {
          event.preventDefault()
        }
      }}
    >
      {drag && !disabled ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-1 hidden h-0.5 bg-ring group-data-[drop=before]/model:top-0 group-data-[drop=after]/model:bottom-0 group-data-[drop]/model:block"
        />
      ) : null}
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
      {legacy ? (
        <span
          data-legacy-tag=""
          className="shrink-0 rounded-[4px] bg-foreground/7 px-[5px] py-px text-[10.5px] leading-[14px] text-muted-foreground"
        >
          {t('agentPicker.legacyTag', 'Legacy')}
        </span>
      ) : null}
      {onTogglePin && !disabled ? (
        <span
          className={cn(
            '-mx-1.5 -my-1 inline-flex',
            !pinned &&
              'opacity-0 group-hover/model:opacity-100 group-data-[selected=true]/model:opacity-100 focus-within:opacity-100'
          )}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                tabIndex={-1}
                aria-label={action}
                aria-pressed={!!pinned}
                onClick={(event) => {
                  event.stopPropagation()
                  onTogglePin()
                }}
              >
                <Pin className={cn('size-3', pinned && 'fill-current')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{action}</TooltipContent>
          </Tooltip>
        </span>
      ) : pinned ? (
        <Pin
          role="img"
          aria-label={t('agentPicker.pinnedModel', 'Pinned')}
          className="size-3 shrink-0 text-muted-foreground"
        />
      ) : null}
      {/* Reserve the check slot so selecting a model cannot rewrap its label. */}
      <span className="flex size-3.5 shrink-0 items-center justify-center">
        {current ? <Check className="size-3.5 text-muted-foreground" /> : null}
      </span>
    </CommandItem>
  )
}
