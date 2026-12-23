import { useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { WorktreeCardsIntroChoice } from '@/store/slices/ui/ui-slice-contract-contextual'
import { useWorktreeCardStyleLabels } from './use-worktree-card-style-labels'

export type WorktreeCardStyleTilesMode = 'classic-to-v2' | 'v1-to-v2'

/** Compact inline segmented control for toggling the live sidebar card preview. */
export function WorktreeCardStyleTiles({
  mode = 'classic-to-v2',
  value,
  disabled = false,
  onChange
}: {
  mode?: WorktreeCardStyleTilesMode
  value: WorktreeCardsIntroChoice
  disabled?: boolean
  onChange: (value: WorktreeCardsIntroChoice) => void
}): React.JSX.Element {
  const t = useTranslate()
  const labels = useWorktreeCardStyleLabels()
  const refs = useRef<Partial<Record<WorktreeCardsIntroChoice, HTMLButtonElement | null>>>({})
  const firstValue: WorktreeCardsIntroChoice = mode === 'v1-to-v2' ? 'v1' : 'classic'
  const options: { value: WorktreeCardsIntroChoice; label: string }[] =
    mode === 'v1-to-v2'
      ? [
          { value: 'v1', label: labels.v1 },
          { value: 'v2', label: labels.v2 }
        ]
      : [
          { value: 'classic', label: labels.classic },
          { value: 'v2', label: labels.v2 }
        ]
  const select = (next: WorktreeCardsIntroChoice): void => {
    onChange(next)
    refs.current[next]?.focus()
  }
  return (
    <div
      role="radiogroup"
      aria-label={t('sidebar.worktreeCardsIntroNotice.switchLabel', 'Card style')}
      className="mt-3 flex w-full items-center gap-0.5 rounded-[9px] bg-foreground/[0.06] p-[3px] dark:bg-black/40"
      onKeyDown={(event) => {
        if (disabled) {
          return
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          event.preventDefault()
          select(firstValue)
        } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
          event.preventDefault()
          select('v2')
        }
      }}
    >
      {options.map((option) => {
        const checked = option.value === value
        return (
          <button
            key={option.value}
            ref={(node) => {
              refs.current[option.value] = node
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            data-card-style-tile={option.value}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              'h-[26px] flex-1 cursor-pointer rounded-[6.5px] px-2 text-xs font-medium outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-popover disabled:cursor-default disabled:opacity-60 motion-reduce:transition-none',
              checked
                ? 'bg-background text-foreground shadow-xs dark:bg-foreground/[0.17] dark:shadow-[0_1px_2px_rgb(0_0_0/0.4),inset_0_1px_0_rgb(255_255_255/0.1)]'
                : 'text-muted-foreground enabled:hover:text-foreground dark:text-foreground/65 dark:enabled:hover:text-foreground'
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
