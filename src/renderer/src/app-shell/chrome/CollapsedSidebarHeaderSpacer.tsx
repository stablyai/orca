import { createContext, useContext } from 'react'
import { cn } from '@/lib/class-names'

// An inherited width on the app root restyles every open pane when the sidebar toggles.
export const CollapsedSidebarHeaderWidthContext = createContext(0)

export function CollapsedSidebarHeaderSpacer({
  className
}: {
  className?: string
}): React.JSX.Element {
  const width = useContext(CollapsedSidebarHeaderWidthContext)
  return <div className={cn('shrink-0', className)} style={{ width }} />
}
