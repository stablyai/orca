import { AlertCircle, ChevronRight, Minimize2 } from 'lucide-react'
import { cn } from '@/lib/class-names'

export type NativeChatCompactionRowState = 'running' | 'compacted' | 'failed'

/** A compaction marks where the agent's history was summarized: a centered label between two
 *  short fading rules, so it reads as a quiet break without a line across the transcript. Each
 *  rule fades in toward the label, from whichever side the reading direction puts it on. */
export function NativeChatCompactionRow({
  label,
  sizes,
  detail,
  state = 'compacted'
}: {
  label: string
  /** The context sizes the provider reported, such as "152k → 9.8k tokens". */
  sizes?: string
  /** A failure's whole provider detail, which the sentence may cut. */
  detail?: string
  state?: NativeChatCompactionRowState
}): React.JSX.Element {
  const failed = state === 'failed'
  const rule = failed ? 'to-destructive/40' : 'to-foreground/25 dark:to-foreground/15'
  const Icon = failed ? AlertCircle : state === 'running' ? Minimize2 : ChevronRight
  return (
    <span
      role={state === 'compacted' ? undefined : 'separator'}
      aria-label={sizes ? `${label} · ${sizes}` : label}
      title={detail}
      className={cn(
        'flex items-center justify-center gap-2.5 py-3 text-xs',
        failed ? 'text-destructive' : 'text-chat-foreground-faint'
      )}
    >
      <span
        aria-hidden
        className={cn('h-px w-7 shrink-0 bg-linear-to-r from-transparent rtl:bg-linear-to-l', rule)}
      />
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Icon
          aria-hidden
          className={cn(
            'size-3 shrink-0',
            state === 'compacted' &&
              'transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none'
          )}
        />
        <span
          className={cn(
            failed ? 'text-pretty break-words' : 'truncate',
            state === 'running' && 'shimmer motion-reduce:animate-none'
          )}
        >
          {label}
          {sizes ? <span className="tabular-nums"> · {sizes}</span> : null}
        </span>
      </span>
      <span
        aria-hidden
        className={cn('h-px w-7 shrink-0 bg-linear-to-l from-transparent rtl:bg-linear-to-r', rule)}
      />
    </span>
  )
}
