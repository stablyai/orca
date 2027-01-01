import { useState } from 'react'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { useNativeChatHeightAnimation } from './use-native-chat-height-animation'

/** Mount children only while open or closing; keep open-only work inside a child component. */
export function NativeChatExpandable({
  open,
  children,
  deferMount = false
}: {
  deferMount?: boolean
  open: boolean
  children: React.ReactNode
}): React.JSX.Element | null {
  const [mounted, setMounted] = useState(open || !deferMount)
  const animation = useNativeChatHeightAnimation(open && mounted)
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
      <CollapsibleContent animation={animation}>{children}</CollapsibleContent>
    </Collapsible>
  )
}
