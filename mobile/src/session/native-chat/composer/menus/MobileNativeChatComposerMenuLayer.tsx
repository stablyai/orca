import type { ReactNode, RefObject } from 'react'
import type { HostInstance } from 'react-native'
import type { useMotionState } from '../../../../components/motion/page-motion'

/** The menu's way in and out, for its card to spread on itself: glass under a fading wrapper loses its blur. */
export type ComposerMenuMotion = ReturnType<typeof useMotionState>

export type ComposerMenuLayerProps = {
  anchorRef: RefObject<HostInstance | null>
  /** Turned off, the page keeps drawing what it held while it fades out. */
  open: boolean
  children: (motion?: ComposerMenuMotion) => ReactNode
}

export function MobileNativeChatComposerMenuLayer({ open, children }: ComposerMenuLayerProps) {
  return open ? children() : null
}
