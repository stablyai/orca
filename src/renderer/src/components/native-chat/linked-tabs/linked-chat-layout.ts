import { createContext } from 'react'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

// Only pane commands consume this context. The transcript and composer keep the source tab.
export const LinkedChatLayout = createContext<Pick<Tab, 'id' | 'worktreeId' | 'groupId'> | null>(
  null
)
