// An edited field's before and after as a diff: changed words marked, unchanged text folded.
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  botItemTextDiff,
  foldBotItemTextDiff,
  type BotItemDiffRow
} from '../../../../../shared/bots/bot-item-text-diff'

const hasGap = (row: BotItemDiffRow): boolean =>
  row.kind === 'gap' || row.segments.some((segment) => segment.kind === 'gap')

function DiffRow({ row, full }: { row: BotItemDiffRow; full: boolean }): React.JSX.Element {
  if (row.kind === 'gap') {
    return <div className="px-2 text-muted-foreground select-none">⋯</div>
  }
  const Line = row.kind === 'add' ? 'ins' : row.kind === 'del' ? 'del' : 'div'
  return (
    <Line
      className={cn(
        'flex gap-1.5 px-2 no-underline',
        row.kind === 'add' && 'bg-[var(--diff-added-background)] text-foreground',
        row.kind === 'del' && 'bg-[var(--diff-removed-background)] text-foreground',
        row.kind === 'context' && 'text-muted-foreground'
      )}
    >
      <span aria-hidden className="w-2 shrink-0 text-center text-muted-foreground select-none">
        {row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''}
      </span>
      <span
        className={cn(
          'min-h-[1lh] min-w-0 flex-1',
          row.kind === 'context' && !full ? 'truncate' : 'whitespace-pre-wrap'
        )}
      >
        {row.segments.map((segment, index) =>
          segment.kind === 'gap' ? (
            <span key={index} className="text-muted-foreground select-none">
              {' ⋯ '}
            </span>
          ) : segment.kind === 'changed' ? (
            <span
              key={index}
              className={cn(
                'rounded-[2px]',
                row.kind === 'add'
                  ? 'bg-[var(--diff-added-gutter)]'
                  : 'bg-[var(--diff-removed-gutter)]'
              )}
            >
              {segment.text}
            </span>
          ) : (
            segment.text
          )
        )}
      </span>
    </Line>
  )
}

export function BotItemTextDiff({ from, to }: { from: string; to: string }): React.JSX.Element {
  const t = useTranslate()
  const [full, setFull] = useState(false)
  const rows = botItemTextDiff(from, to)
  const folded = foldBotItemTextDiff(rows)
  return (
    <div className="mt-1">
      <div
        // Focusable so the rows can be scrolled from the keyboard.
        tabIndex={0}
        className="max-h-72 overflow-auto rounded-md border border-border py-1 scrollbar-sleek focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      >
        {(full ? rows : folded).map((row, index) => (
          <DiffRow key={index} row={row} full={full} />
        ))}
      </div>
      {folded.some(hasGap) ? (
        <button
          type="button"
          aria-expanded={full}
          className="mt-1 text-xs font-medium text-foreground hover:underline"
          onClick={() => setFull(!full)}
        >
          {full
            ? t('bots.items.view.showLess', 'Show less')
            : t('bots.items.view.showMore', 'Show more')}
        </button>
      ) : null}
    </div>
  )
}
