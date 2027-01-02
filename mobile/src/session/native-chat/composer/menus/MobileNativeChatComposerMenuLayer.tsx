import type { ReactNode, RefObject } from 'react'
import type { HostInstance } from 'react-native'

export type ComposerMenuLayerProps = {
  anchorRef: RefObject<HostInstance | null>
  /** Turned off, the page keeps drawing what it held while it fades out. */
  open: boolean
  children: ReactNode
}

export function MobileNativeChatComposerMenuLayer({ open, children }: ComposerMenuLayerProps) {
  return open ? children : null
}
