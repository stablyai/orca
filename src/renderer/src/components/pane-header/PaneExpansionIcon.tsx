import { Maximize2, Minimize2 } from 'lucide-react'
import { cn } from '@/lib/class-names'

export function PaneExpansionIcon({ expanded, menu }: { expanded: boolean; menu?: boolean }) {
  const size = menu ? 'size-3' : 'size-2.5'
  return (
    <span
      className={cn('pane-expansion-icon', menu ? 'size-[15px]' : 'size-4 rounded-sm')}
      data-expanded={expanded}
      aria-hidden
    >
      <Maximize2 className={size} />
      <Minimize2 className={size} />
    </span>
  )
}
