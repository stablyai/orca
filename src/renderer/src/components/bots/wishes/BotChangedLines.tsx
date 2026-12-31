// Lines of a bot's soul or memory that went and came, in the chat diffs' colors: its History and a request.
import { cn } from '@/lib/class-names'
import type { BotChangedRow } from '#shared/bots/wishes/bot-wish-text-change'

const ROW = {
  same: { sign: ' ', row: 'text-foreground', strong: undefined },
  old: {
    sign: '−',
    row: 'bg-[var(--diff-removed-background)] text-chat-diff-removed',
    strong: 'bg-[var(--diff-removed-emphasis)]'
  },
  new: {
    sign: '+',
    row: 'bg-[var(--diff-added-background)] text-chat-diff-added',
    strong: 'bg-[var(--diff-added-emphasis)]'
  }
} as const

export function BotChangedLines({ rows }: { rows: readonly BotChangedRow[] }): React.JSX.Element {
  return (
    <div className="overflow-hidden rounded-md font-mono text-2xs leading-[17px]">
      {rows.map(({ kind, parts }, at) => (
        <div
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- a line and its words have no identity but their place.
          key={at}
          className={cn('flex gap-1.5 px-2 py-1 whitespace-pre-wrap wrap-anywhere', ROW[kind].row)}
        >
          <span className="w-[1ch] shrink-0 select-none">{ROW[kind].sign}</span>
          <span className="min-w-0">
            {parts.map(({ text, strong }, part) => (
              // oxlint-disable-next-line react-doctor/no-array-index-as-key -- a line and its words have no identity but their place.
              <span key={part} className={strong ? cn('rounded-xs', ROW[kind].strong) : undefined}>
                {/* An empty line that goes or comes. */}
                {text || (kind === 'same' ? '' : '↵')}
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  )
}
