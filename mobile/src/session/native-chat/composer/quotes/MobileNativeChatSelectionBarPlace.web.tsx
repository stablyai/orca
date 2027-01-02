import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** Draws the selection bar in the chat's floating layer, or in place without one. */
export function MobileNativeChatSelectionBarPlace({
  host,
  children
}: {
  host: unknown
  children: ReactNode
}): ReactNode {
  return host instanceof HTMLElement ? createPortal(children, host) : children
}
