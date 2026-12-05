import { createContext } from 'react'

export const NativeChatMarkdownCodeBlockContext = createContext<{
  rowKey?: string
  growing: boolean
  /** An agent's reply in a chat, where ```orca-ui blocks draw as cards. */
  cards?: boolean
}>({ growing: false })
