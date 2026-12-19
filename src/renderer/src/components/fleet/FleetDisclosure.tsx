import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/class-names'
import {
  isFleetHostExpanded,
  setFleetHostExpanded
} from '../../../../shared/orchestration/fleet-dashboard/fleet-expanded-hosts'

// The last reveal the owner toggled past in each disclosure, so it no longer holds that one open.
const obeyedReveal = new Map<string, number>()

/** A long list (a host's agents, a section of workers, a pool) behind one summary row, kept open or
 *  closed per key while the app runs. */
export function FleetDisclosure({
  expansionKey,
  title,
  detail,
  icon,
  heading = false,
  defaultOpen = false,
  revealSeq = null,
  flush = false,
  forceOpen = false,
  children
}: {
  expansionKey: string
  title: string
  /** The list in short, after the title. */
  detail?: string
  icon?: React.ReactNode
  /** A section title rather than a list toggle inside a card. */
  heading?: boolean
  /** Open until the owner first closes it. */
  defaultOpen?: boolean
  /** A host chip's open (by seq) that names something inside: opens it once. */
  revealSeq?: number | null
  /** Sits right under a divider that already spaces it. */
  flush?: boolean
  /** Held open while it shows something that needs a look (a drain, a move that may not run). */
  forceOpen?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(() => isFleetHostExpanded(expansionKey, defaultOpen))
  // A reveal holds it open until the owner next toggles it, which marks that reveal obeyed.
  const [obeyed, setObeyed] = useState(() => obeyedReveal.get(expansionKey) ?? null)
  const revealing = revealSeq !== null && obeyed !== revealSeq
  const toggle = (next: boolean): void => {
    if (revealSeq !== null) {
      obeyedReveal.set(expansionKey, revealSeq)
      setObeyed(revealSeq)
    }
    setFleetHostExpanded(expansionKey, next)
    setOpen(next)
  }
  return (
    <Collapsible
      open={open || revealing || forceOpen}
      onOpenChange={toggle}
      className={flush ? undefined : 'mt-2'}
    >
      <CollapsibleTrigger variant="inline">
        <ChevronRight className="size-3 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
        {icon}
        <span className={cn('shrink-0', heading ? 'font-semibold' : 'font-medium')}>{title}</span>
        {detail ? <span className="truncate">· {detail}</span> : null}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1 space-y-1">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}
