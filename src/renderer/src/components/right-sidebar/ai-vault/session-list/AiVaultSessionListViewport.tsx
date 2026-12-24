import type { ReactNode, Ref } from 'react'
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
  if (!insetScrollbar) {
    return (
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden scrollbar-sleek"
      >
        {children}
      </div>
    )
  }
  return (
    <ScrollArea
      type="auto"
      className="min-h-0 flex-1"
      scrollbarClassName="mt-8 h-auto"
      viewportRef={scrollRef}
      viewportClassName="[&>div]:block!"
    >
      {children}
    </ScrollArea>
  )
}
