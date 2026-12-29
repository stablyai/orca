import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreEntry, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '#shared/worktree/types'
import { holdsAgent, isAmbiguousFolder, ownedTabs } from './plain-thread-homes'
import { isUnnamedThread } from './unnamed-thread-name'

const NO_TABS: readonly Tab[] = []

export function useIsUnnamedThread(worktree: Worktree): boolean {
  return isUnnamedThread(worktree, useTranslate())
}

/** Every tab of a thread without a project, or none while an agent's own row or name says what it is. */
export function useThreadHomeTabs(worktree: Worktree, listed: boolean): readonly Tab[] {
  const allTabs = useAppStoreEntry(
    'unifiedTabsByWorktree',
    listed && isThreadHomeWorktree(worktree) ? worktree.id : null
  )
  const ambiguous = useAppStoreKeyWhen(
    !!allTabs?.length,
    'folderWorkspaces',
    (folders) => isAmbiguousFolder(folders, worktree.id),
    false
  )
  const groups = useAppStoreEntry(
    'groupsByWorktree',
    allTabs && allTabs.length > 1 ? worktree.id : null
  )
  const tabs = useMemo(() => {
    if (!allTabs?.length) {
      return NO_TABS
    }
    const owned = ownedTabs(allTabs, worktree, ambiguous)
    if (!groups?.length || owned.length < 2) {
      return owned
    }
    const remaining = new Map(owned.map((tab) => [tab.id, tab]))
    const ordered: Tab[] = []
    for (const group of groups) {
      for (const id of group.tabOrder) {
        const tab = remaining.get(id)
        if (tab && tab.groupId === group.id) {
          ordered.push(tab)
          remaining.delete(id)
        }
      }
    }
    return [...ordered, ...remaining.values()]
  }, [allTabs, ambiguous, groups, worktree])
  const agent = useAppStoreEntry('tabsByWorktree', tabs.length ? worktree.id : null, (terminals) =>
    holdsAgent(tabs, terminals)
  )
  return agent ? NO_TABS : tabs
}
