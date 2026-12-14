import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  isFleetHostExpanded,
  setFleetHostExpanded
} from '../../../../shared/orchestration/fleet-dashboard/fleet-expanded-hosts'

/** A host's long list (its agents, its placed workers) behind one summary row, collapsed until
 *  opened and kept open per host while the app runs. */
export function FleetDisclosure({
  expansionKey,
  title,
  detail,
  flush = false,
  forceOpen = false,
  children
}: {
  expansionKey: string
  title: string
  /** The list in short, after the title. */
  detail?: string
  /** Sits right under a divider that already spaces it. */
  flush?: boolean
  /** Held open while it shows something that needs a look (a drain, a move that may not run). */
  forceOpen?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(() => isFleetHostExpanded(expansionKey))
  return (
    <Collapsible
      open={open || forceOpen}
      onOpenChange={(next) => {
        setFleetHostExpanded(expansionKey, next)
        setOpen(next)
      }}
      className={flush ? undefined : 'mt-2'}
    >
      <CollapsibleTrigger variant="inline">
        <ChevronRight className="size-3 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
        <span className="shrink-0 font-medium">{title}</span>
        {detail ? <span className="truncate">· {detail}</span> : null}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1 space-y-1">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}
