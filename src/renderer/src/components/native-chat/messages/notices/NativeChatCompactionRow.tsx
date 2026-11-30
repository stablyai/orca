import { Minimize2 } from 'lucide-react'

/** A compaction marks where the agent's history was summarized: a centered label between two
 *  short fading rules, so it reads as a quiet break without a line across the transcript. Each
 *  rule fades in toward the label, from whichever side the reading direction puts it on. */
export function NativeChatCompactionRow({ label }: { label: string }): React.JSX.Element {
  return (
    <div
      role="separator"
      aria-label={label}
      className="flex items-center justify-center gap-2.5 py-1 text-xs text-chat-foreground-faint"
    >
      <span
        aria-hidden
        className="h-px w-7 shrink-0 bg-linear-to-r from-transparent to-foreground/25 rtl:bg-linear-to-l dark:to-foreground/15"
      />
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Minimize2 aria-hidden className="size-3 shrink-0" />
        <span className="truncate">{label}</span>
      </span>
      <span
        aria-hidden
        className="h-px w-7 shrink-0 bg-linear-to-l from-transparent to-foreground/25 rtl:bg-linear-to-r dark:to-foreground/15"
      />
    </div>
  )
}
