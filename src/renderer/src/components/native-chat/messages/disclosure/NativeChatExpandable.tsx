import { useState } from 'react'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'

/** Mount children only while open or closing; keep open-only work inside a child component. */
export function NativeChatExpandable({
  open,
  openByDefault = false,
  children,
  deferMount = false
}: {
  deferMount?: boolean
  open: boolean
  /** When this changes `open`, no one clicked here: the reader's place is kept without an animation. */
  openByDefault?: boolean
  children: React.ReactNode
}): React.JSX.Element | null {
  const [mounted, setMounted] = useState(open || !deferMount)
  // Radix cancels a mount's opening animation only after the children's layout effects. One that reads
  // layout sees the first frame, 0 px tall, and the shorter transcript moves a reader near its end.
  const [last, setLast] = useState({ open, openByDefault, animates: !open })
  if (last.open !== open || last.openByDefault !== openByDefault) {
    const animates = last.open === open ? last.animates : last.openByDefault === openByDefault
    setLast({ open, openByDefault, animates })
  }
  if (!open && !mounted) {
    return null
  }

  // Radix skips the opening animation on mount. Mount closed once, then open before paint.
  function onMount(panel: HTMLDivElement | null): void {
    if (panel) {
      setMounted(true)
    }
  }

  return (
    <Collapsible ref={mounted ? undefined : onMount} open={open && mounted}>
      <CollapsibleContent animation={last.animates ? 'height' : 'none'}>
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
}
