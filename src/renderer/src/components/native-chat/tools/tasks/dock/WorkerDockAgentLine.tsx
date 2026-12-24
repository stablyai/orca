import { cn } from '@/lib/class-names'

/** Line 2 of an agent's row: what it does now, cut first, then what it runs on and has used. */
export function WorkerDockAgentLine({
  activity,
  facts
}: {
  activity: React.ReactNode
  facts?: string
}): React.JSX.Element | null {
  return activity || facts ? (
    <span
      data-worker-dock-detail=""
      className="@container/agent-line flex min-w-0 items-baseline gap-3 text-2xs text-muted-foreground"
    >
      {activity ? <span className="min-w-0 flex-1 truncate">{activity}</span> : null}
      {facts ? (
        <span className={cn('shrink-0 tabular-nums', activity && '@max-[17rem]/agent-line:hidden')}>
          {facts}
        </span>
      ) : null}
    </span>
  ) : null
}
