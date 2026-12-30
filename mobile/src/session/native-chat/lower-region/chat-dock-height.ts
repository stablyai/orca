import { createContext, useState } from 'react'
import { createListenerSet } from '../../../../../src/shared/collections/listener-set'

/** How tall the box, and what is stacked on it, is in the chat shown now; 0 while none is. */
export type ChatDockHeight = {
  read: () => number
  report: (height: number) => void
  subscribe: (listener: () => void) => () => void
}

export function useChatDockHeight(): ChatDockHeight {
  const [dock] = useState((): ChatDockHeight => {
    const listeners = createListenerSet()
    let height = 0
    return {
      read: () => height,
      report: (next) => {
        if (next !== height) {
          height = next
          listeners.notify()
        }
      },
      subscribe: listeners.subscribe
    }
  })
  return dock
}

/** Its own store, so a box growing by a line redraws only what floats over it, not the screen around the chat. */
export const ChatDockHeightContext = createContext<ChatDockHeight | null>(null)
