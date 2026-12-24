import { AlertCircle, Minimize2 } from 'lucide-react'
import { cn } from '@/lib/class-names'

export type NativeChatCompactionRowState = 'running' | 'compacted' | 'failed'

/** A compaction marks where the agent's history was summarized: a centered label between two
 *  short fading rules, so it reads as a quiet break without a line across the transcript. Each
 *  rule fades in toward the label, from whichever side the reading direction puts it on. */
export function NativeChatCompactionRow({
  label,
  sizes,
  detail,
  state = 'compacted',
  action
}: {
  label: string
  /** The context sizes the provider reported, such as "152k → 9.8k tokens". */
  sizes?: string
  /** A failure's whole provider detail, which the sentence may cut. */
  detail?: string
  state?: NativeChatCompactionRowState
  /** A control beside the label. */
  action?: React.ReactNode
}): React.JSX.Element {
  const failed = state === 'failed'
  const rule = failed ? 'to-destructive/40' : 'to-foreground/25 dark:to-foreground/15'
  const Icon = failed ? AlertCircle : Minimize2
  return (
    <div
      // A separator hides its children from assistive technology, so one with a control is a group.
      role={action ? 'group' : 'separator'}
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
        <Icon aria-hidden className="size-3 shrink-0" />
        <span
          className={cn(
            failed ? 'text-pretty break-words' : 'truncate',
            state === 'running' && 'shimmer shimmer-steps-30 motion-reduce:animate-none'
          )}
        >
          {label}
          {sizes ? <span className="tabular-nums"> · {sizes}</span> : null}
        </span>
      </span>
      {action ? <span className="-my-1 flex shrink-0">{action}</span> : null}
      <span
        aria-hidden
        className={cn('h-px w-7 shrink-0 bg-linear-to-l from-transparent rtl:bg-linear-to-r', rule)}
      />
    </div>
  )
}
