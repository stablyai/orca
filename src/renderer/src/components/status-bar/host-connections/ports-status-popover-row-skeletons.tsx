import type { WorkspacePortGroup } from '@/lib/workspace-ports/workspace-port-groups'
import type { WorkspacePort } from '../../../../../shared/workspace/ports/workspace-ports'

/** Holds a port row's exact height while its actions chunk loads (a touch or cold click skips hover preload). */
export function PortRowSkeleton({ port }: { port: WorkspacePort }): React.JSX.Element {
  return (
    <div className="grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-2 rounded-md px-2 py-1.5">
      <span className="font-mono text-[12px] font-semibold tabular-nums text-foreground">
        {port.port}
      </span>
      <div className="min-w-0 space-y-0.5" aria-hidden>
        <div className="flex h-5 items-center">
          <div className="h-2.5 w-28 max-w-full rounded-sm bg-muted" />
        </div>
        <div className="flex items-center text-3xs">
          <div className="h-2 w-20 max-w-full rounded-sm bg-muted/70" />
          {' '}
        </div>
      </div>
    </div>
  )
}

export function WorkspaceGroupRowsSkeleton({
  group
}: {
  group: WorkspacePortGroup
}): React.JSX.Element {
  return (
    <section className="border-t border-border/40 first:border-t-0">
      <div className="flex items-center justify-between gap-2 border-b border-border/40 bg-popover px-3 py-2">
        <span className="min-w-0 truncate text-[12px] font-medium text-foreground">
          {group.displayName}
        </span>
        <span className="flex h-5 shrink-0 items-center font-mono text-[10px] text-muted-foreground/70">
          {group.ports.length}
        </span>
      </div>
      <div className="px-1 pb-1">
        {group.ports.map((port) => (
          <PortRowSkeleton key={port.id} port={port} />
        ))}
      </div>
    </section>
  )
}
