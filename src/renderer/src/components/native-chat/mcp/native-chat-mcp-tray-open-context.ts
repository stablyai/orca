import { createContext } from 'react'

/** Opens this chat's `/mcp` list; absent where the chat has none. */
export const NativeChatMcpTrayOpenContext = createContext<(() => void) | undefined>(undefined)
