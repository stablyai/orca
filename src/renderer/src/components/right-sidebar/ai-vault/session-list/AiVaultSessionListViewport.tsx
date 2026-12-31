import type { ReactNode, Ref } from 'react'
import { cn } from '@/lib/class-names'
import { ScrollArea } from '@/components/ui/scroll-area'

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
    <ScrollArea
      type="auto"
      className="min-h-0 flex-1"
      // An overlay bar inside the 8px gutter keeps both sides of a card equal.
      scrollbarClassName={cn('w-2', insetScrollbar && 'mt-8 h-auto')}
      viewportRef={scrollRef}
      viewportClassName="[&>div]:flex! [&>div]:min-h-full [&>div]:flex-col"
    >
      {children}
    </ScrollArea>
  )
}
