import { createContext } from 'react'

/** The terminal pane a chat without a chat tab shows, so its code block runs outlive a switch to Terminal and back. */
export const NativeChatRunPaneContext = createContext<string | null>(null)
