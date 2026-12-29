import type { ReactNode, Ref } from 'react'
import { cn } from '@/lib/class-names'

export function AiVaultSessionListViewport({
  scrollRef,
  insetScrollbar,
  children
}: {
  scrollRef: Ref<HTMLDivElement>
  insetScrollbar: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      ref={scrollRef}
      className={cn(
        'worktree-sidebar-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden',
        // Start the track below the pinned group header.
        insetScrollbar && '[&::-webkit-scrollbar-track]:mt-8'
      )}
    >
      {children}
    </div>
  )
}
