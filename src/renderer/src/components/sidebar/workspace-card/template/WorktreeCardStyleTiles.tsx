import { useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { WorktreeCardsIntroChoice } from '@/store/slices/ui/ui-slice-contract-contextual'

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
  const refs = useRef<Partial<Record<WorktreeCardsIntroChoice, HTMLButtonElement | null>>>({})
  const firstValue: WorktreeCardsIntroChoice = mode === 'v1-to-v2' ? 'v1' : 'classic'
  const options: { value: WorktreeCardsIntroChoice; label: string }[] =
    mode === 'v1-to-v2'
      ? [
          {
            value: 'v1',
            label: t('sidebar.worktreeCardsIntroNotice.current', 'Current')
          },
          {
            value: 'v2',
            label: t('sidebar.worktreeCardsIntroNotice.new', 'New')
          }
        ]
      : [
          { value: 'classic', label: t('sidebar.worktreeCardsIntroNotice.classic', 'Classic') },
          { value: 'v2', label: t('sidebar.worktreeCardsIntroNotice.new', 'New') }
        ]
  const select = (next: WorktreeCardsIntroChoice): void => {
    onChange(next)
    refs.current[next]?.focus()
  }
  return (
    <div
      role="radiogroup"
      aria-label={t('sidebar.worktreeCardsIntroNotice.switchLabel', 'Card style')}
      className="inline-flex items-center rounded-[7px] border border-foreground/10 bg-foreground/[0.06] p-0.5 dark:border-white/[0.07] dark:bg-black/25"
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
              'h-[22px] cursor-pointer rounded-[5px] border px-2.5 text-xs font-medium outline-none transition-[background-color,border-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-popover disabled:cursor-default disabled:opacity-60 motion-reduce:transition-none',
              checked
                ? 'border-foreground/12 bg-background text-foreground shadow-xs dark:border-white/[0.14] dark:bg-foreground/[0.14]'
                : 'border-transparent text-muted-foreground enabled:hover:text-foreground'
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
