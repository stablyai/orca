import { cn } from '@/lib/class-names'
import type { WorkflowRunView } from '../../../../../../../shared/agent-status/presentation/workflow-run-view'

/** A row's one line: its title, then what it does now, which gives way first, then its counts. */
export function WorkerDockRowLine({
  title,
  detail,
  end
}: {
  title: React.ReactNode
  detail?: React.ReactNode
  end?: React.ReactNode
}): React.JSX.Element {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className={cn('min-w-0 truncate', detail && 'max-w-[65%]')}>{title}</span>
      {detail ? (
        <span
          data-worker-dock-detail=""
          className="@container/detail min-w-0 flex-1 basis-0 text-2xs font-normal text-muted-foreground"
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
  'transition-[width,background-color] duration-200 ease-out motion-reduce:transition-none'

/** A run's agents, one segment each: done ones first, then failed, working and yet to start. */
export function WorkerDockWorkflowProgress({ run }: { run: WorkflowRunView }): React.JSX.Element {
  const { done, failed, running, total } = run
  const parts = [
    { key: 'done', count: done, color: 'bg-foreground/80' },
    { key: 'failed', count: failed, color: 'bg-destructive' },
    { key: 'running', count: running, color: 'bg-muted-foreground/70' }
  ]
  const segments = parts.flatMap(({ count, color }) => Array.from({ length: count }, () => color))
  return (
    // The row's label says the counts.
    <span
      aria-hidden="true"
      className="flex items-baseline gap-2 text-2xs font-normal text-muted-foreground tabular-nums"
    >
      <span
        className={cn(
          'flex h-1 w-20 self-center overflow-hidden rounded-full @max-[24rem]/dock-row:hidden',
          total > 8 ? 'gap-px' : 'gap-0.5'
        )}
      >
        {total > 0 && total <= MAX_SEGMENTS ? (
          Array.from({ length: total }, (_, at) => (
            <span
              key={at}
              data-worker-dock-segment=""
              className={cn(
                'min-w-0 flex-1 rounded-[1px]',
                FILL,
                segments[at] ?? 'bg-muted-foreground/25'
              )}
            />
          ))
        ) : (
          <span className="flex min-w-0 flex-1 bg-muted-foreground/25">
            {parts.map(({ key, count, color }) => (
              <span
                key={key}
                // One of many still shows.
                className={cn('shrink-0', color, FILL, count > 0 && 'min-w-0.5')}
                style={{ width: total ? `${(100 * count) / total}%` : 0 }}
              />
            ))}
          </span>
        )}
      </span>
      <span className="min-w-7 text-right">
        {done}/{total}
      </span>
    </span>
  )
}
