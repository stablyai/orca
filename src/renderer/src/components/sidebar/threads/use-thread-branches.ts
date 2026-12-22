import { useCallback, useMemo } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useThreadDisplay } from './ThreadDisplayMenu'
import type { useThreadHistory } from './thread-history'
import type { SidebarThread } from './thread-record'
import { threadId } from './thread-tree'
import { useThreadParents } from './use-thread-parents'

const branchKey = (thread: SidebarThread) => `thread:${threadId(thread)}`

export const toggleBranch = (thread: SidebarThread) =>
  appStoreActions.toggleCollapsedGroup(branchKey(thread))

/** The threads the display options let in, open and closed ones together, and how they nest. */
export function useThreadBranches(history: ReturnType<typeof useThreadHistory>, visible: boolean) {
  const { botChats, delegatedChats } = useThreadDisplay()
  const { threads, doneThreads, closed } = history
  const listed = useMemo(() => {
    const isListed = ({ origin }: SidebarThread) =>
      origin === 'bot' ? botChats : origin !== 'delegated' || delegatedChats
    return {
      threads: [...threads, ...closed.threads].filter(isListed),
      doneThreads: [...doneThreads, ...closed.doneThreads].filter(isListed)
    }
  }, [threads, doneThreads, closed.threads, closed.doneThreads, botChats, delegatedChats])
  const parents = useThreadParents(
    // Threads turned off asks the hosts nothing.
    useMemo(() => (visible ? [...listed.threads, ...listed.doneThreads] : []), [listed, visible])
  )
  const collapsedGroups = useAppStoreKey('collapsedGroups')
  const isCollapsed = useCallback(
    (thread: SidebarThread) => collapsedGroups.has(branchKey(thread)),
    [collapsedGroups]
  )
  return { ...listed, parents, isCollapsed }
}
