import { createContext, type RefObject } from 'react'

/** The enclosing chat surface's root while that surface is the visible, focused pane; null otherwise. */
export const NativeChatFocusedSurfaceRootContext =
  createContext<RefObject<HTMLElement | null> | null>(null)
