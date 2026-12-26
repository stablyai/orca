import { createContext } from 'react'

/** What a mounted chat offers the surface hosts beneath it: the session's identity and the composer's send. */
export type MobileNativeChatA2uiContextValue = {
  sessionId: string
  sendAction: (line: string) => void
}

export const MobileNativeChatA2uiContext = createContext<MobileNativeChatA2uiContextValue | null>(
  null
)
