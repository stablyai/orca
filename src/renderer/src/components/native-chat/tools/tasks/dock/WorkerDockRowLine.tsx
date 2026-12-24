import { cn } from '@/lib/class-names'
import type { WorkflowRunView } from '../../../../../../../shared/agent-status/presentation/workflow-run-view'

/** A row's one line: its title, then what it does now, which gives way first, then its counts. */
export function WorkerDockRowLine({
  title,
  detail,
  failed,
  end
}: {
  title: React.ReactNode
  detail?: React.ReactNode
  /** The detail says why it failed. */
  failed?: boolean
  end?: React.ReactNode
}): React.JSX.Element {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className={cn('min-w-0 truncate', detail && 'max-w-[65%]')}>{title}</span>
      {detail ? (
        <span
          data-worker-dock-detail=""
          className={cn(
            '@container/detail min-w-0 flex-1 basis-0 text-2xs font-normal',
            failed ? 'text-destructive' : 'text-muted-foreground'
          )}
        >
          {/* Too little room for a word says nothing. */}
          <span className="block truncate @max-[3.5rem]/detail:invisible">{detail}</span>
        </span>
      ) : null}
      {end ? <span className="ml-auto shrink-0">{end}</span> : null}
    </span>
  )
}

// Past this many phases a segment is too thin to read.
const MAX_SEGMENTS = 8

/** A run's agents, done and failed, one segment per phase, so a phase yet to start shows as empty. */
export function WorkerDockWorkflowProgress({ run }: { run: WorkflowRunView }): React.JSX.Element {
  const segments = run.phases.length > MAX_SEGMENTS ? [{ ...run, index: 0 }] : run.phases
  const share = (count: number, total: number) => ({
    width: total ? `${(100 * count) / total}%` : 0
  })
  return (
    // The row's label says the counts.
    <span
      aria-hidden="true"
      className="flex items-baseline gap-2 text-2xs font-normal text-muted-foreground tabular-nums"
    >
      <span className="flex h-1 w-20 gap-0.5 self-center @max-[24rem]/dock-row:hidden">
        {segments.map(({ index, done, failed, total }) => (
          <span
            key={index ?? 'unphased'}
            className="flex min-w-0 flex-1 overflow-hidden rounded-full bg-muted-foreground/30"
          >
            <span className="bg-foreground/80" style={share(done, total)} />
            <span className="bg-destructive" style={share(failed, total)} />
          </span>
        ))}
      </span>
      <span className="min-w-7 text-right">
        {run.done}/{run.total}
      </span>
    </span>
  )
}
