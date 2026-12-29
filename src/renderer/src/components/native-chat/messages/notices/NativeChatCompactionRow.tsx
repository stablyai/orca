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
  const rule = cn(
    'h-px w-7 shrink-0 from-transparent @max-3xs/compaction:hidden',
    failed ? 'to-destructive/40' : 'to-foreground/25 dark:to-foreground/15'
  )
  const Icon = failed ? AlertCircle : Minimize2
  return (
    <div
      role="separator"
      aria-label={sizes ? `${label} · ${sizes}` : label}
      title={detail}
      className={cn(
        '@container/compaction flex items-center justify-center gap-2.5 py-3 text-sm',
        failed ? 'text-destructive' : 'text-chat-foreground-faint'
      )}
    >
      <span aria-hidden className={cn('bg-linear-to-r rtl:bg-linear-to-l', rule)} />
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span
          className={cn(
            'min-w-0 [overflow-wrap:anywhere]',
            failed ? 'text-pretty' : 'text-center text-balance',
            state === 'running' && 'shimmer shimmer-steps-30 motion-reduce:animate-none'
          )}
        >
          {label}
          {sizes ? (
            <>
              <span className="@max-md/compaction:hidden">{'\u00a0· '}</span>
              <span className="inline-block tabular-nums @max-md/compaction:block">{sizes}</span>
            </>
          ) : null}
        </span>
      </span>
      <span aria-hidden className={cn('bg-linear-to-l rtl:bg-linear-to-r', rule)} />
    </div>
  )
}
