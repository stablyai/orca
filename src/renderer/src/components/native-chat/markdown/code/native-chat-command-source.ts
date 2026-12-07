import { createContext } from 'react'

export type NativeChatCommandSource = {
  tabId: string
  worktreeId: string
  cwd: string
  environmentId: string | null
}

export const NativeChatCommandSourceContext = createContext<NativeChatCommandSource | null>(null)
