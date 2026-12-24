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

// Past this many agents a segment is too thin to read, so the bar is one piece.
const MAX_SEGMENTS = 16
const FILL =
  'transition-[width,background-color] duration-300 ease-out motion-reduce:transition-none'

/** A run's agents, one segment each: done ones first, then failed, then those still to finish. */
export function WorkerDockWorkflowProgress({ run }: { run: WorkflowRunView }): React.JSX.Element {
  const { done, failed, total } = run
  const share = (count: number) => ({ width: total ? `${(100 * count) / total}%` : 0 })
  return (
    // The row's label says the counts.
    <span
      aria-hidden="true"
      className="flex items-baseline gap-2 text-2xs font-normal text-muted-foreground tabular-nums"
    >
      <span className="flex h-1 w-20 gap-0.5 self-center overflow-hidden rounded-full @max-[24rem]/dock-row:hidden">
        {total > 0 && total <= MAX_SEGMENTS ? (
          Array.from({ length: total }, (_, at) => (
            <span
              key={at}
              data-worker-dock-segment=""
              className={cn(
                'min-w-0 flex-1 rounded-[1px]',
                FILL,
                at < done
                  ? 'bg-foreground/80'
                  : at < done + failed
                    ? 'bg-destructive'
                    : 'bg-muted-foreground/30'
              )}
            />
          ))
        ) : (
          <span className="flex min-w-0 flex-1 bg-muted-foreground/30">
            <span className={cn('bg-foreground/80', FILL)} style={share(done)} />
            <span className={cn('bg-destructive', FILL)} style={share(failed)} />
          </span>
        )}
      </span>
      <span className="min-w-7 text-right">
        {done}/{total}
      </span>
    </span>
  )
}
