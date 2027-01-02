import type { ReactNode } from 'react'

/** Native screens have no selection bar to move. */
export function MobileNativeChatSelectionBarPlace({
  children
}: {
  host: unknown
  children: ReactNode
}): ReactNode {
  return children
}
