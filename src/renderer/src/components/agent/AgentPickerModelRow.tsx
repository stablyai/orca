import { Check, Star } from 'lucide-react'
import { CommandItem } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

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
  onSelect,
  favorite = false,
  onToggleFavorite,
  dragProps
}: {
  value: string
  label: string
  /** Tells apart rows that share a name (one model from two providers). */
  detail?: string
  /** Marks a searched legacy model row with the shared Legacy tag. */
  legacy?: boolean
  current: boolean
  disabled?: boolean
  onSelect: () => void
  /** The row's model is starred; its star stays visible. */
  favorite?: boolean
  /** Omitted where stars cannot be written; the star then does not render. */
  onToggleFavorite?: () => void
  /** Drag handlers for a pinned Favorites row; bare rows get none. */
  dragProps?: {
    draggable?: boolean
    onDragStart?: (event: React.DragEvent<HTMLDivElement>) => void
    onDragOver?: (event: React.DragEvent<HTMLDivElement>) => void
    onDragLeave?: (event: React.DragEvent<HTMLDivElement>) => void
    onDragEnd?: (event: React.DragEvent<HTMLDivElement>) => void
    onDrop?: (event: React.DragEvent<HTMLDivElement>) => void
  }
}) {
  const t = useTranslate()
  return (
    <CommandItem
      {...dragProps}
      value={value}
      keywords={detail ? [label, detail] : [label]}
      className="group/model-row"
      selection="palette"
      disabled={disabled}
      data-current={current}
      aria-current={current || undefined}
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
      {legacy ? (
        <span
          data-legacy-tag=""
          className="shrink-0 rounded-[4px] bg-foreground/7 px-[5px] py-px text-[10.5px] leading-[14px] text-muted-foreground"
        >
          {t('agentPicker.legacyTag', 'Legacy')}
        </span>
      ) : null}
      {onToggleFavorite ? (
        <button
          type="button"
          tabIndex={-1}
          data-favorite-star={favorite ? 'on' : 'off'}
          aria-label={t(
            favorite ? 'agentPicker.unfavoriteModel' : 'agentPicker.favoriteModel',
            favorite ? 'Remove from favorites' : 'Add to favorites'
          )}
          aria-pressed={favorite}
          className={cn(
            'flex size-4 shrink-0 items-center justify-center rounded-[3px] text-muted-foreground transition-opacity hover:text-foreground',
            // Quiet until hovered, so each row keeps one visible action: picking it.
            favorite
              ? 'opacity-100'
              : 'opacity-0 group-hover/model-row:opacity-100 focus-visible:opacity-100'
          )}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            // The row itself selects on click; the star must only toggle.
            event.preventDefault()
            event.stopPropagation()
            onToggleFavorite()
          }}
        >
          <Star className="size-3.5" fill={favorite ? 'currentColor' : 'none'} />
        </button>
      ) : null}
      {/* Reserve the check slot so selecting a model cannot rewrap its label. */}
      <span className="flex size-3.5 shrink-0 items-center justify-center">
        {current ? <Check className="size-3.5 text-muted-foreground" /> : null}
      </span>
    </CommandItem>
  )
}
