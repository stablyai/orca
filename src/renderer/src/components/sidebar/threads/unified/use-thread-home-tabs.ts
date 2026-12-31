import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreEntry, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '#shared/worktree/types'
import { holdsAgent, isAmbiguousFolder, ownedTabs } from './plain-thread-homes'
import { placeholderTabId } from './thread-archive-rule'
import { isUnnamedThread } from './unnamed-thread-name'

const NO_TABS: readonly Tab[] = []

/** Tells which tabs hold one of these panes. */
export function holdsPane(panes: Iterable<string>): (tab: Tab) => boolean {
  const keys = new Set(panes)
  const tabIds = new Set([...keys].map((key) => parsePaneKey(key)?.tabId ?? placeholderTabId(key)))
  return ({ contentType, entityId }) =>
    contentType === 'agent-session' ? keys.has(chatPaneKey(entityId)) : tabIds.has(entityId)
}

/** A tab can outlive its Done thread; it stays while in front or when nothing else leads here. */
export function withoutSetAside(
  tabs: readonly Tab[],
  frontId: string | undefined,
  setAside: Iterable<string>
): readonly Tab[] {
  const isSetAside = holdsPane(setAside)
  const open = tabs.filter((tab) => tab.id === frontId || !isSetAside(tab))
  return open.length > 0 ? open : tabs
}

export function useIsUnnamedThread(worktree: Worktree): boolean {
  return isUnnamedThread(worktree, useTranslate())
}

/** Every tab of a thread without a project. Without `everyTab`, none while an agent's own row or name
 *  says what the thread is. */
export function useThreadHomeTabs(
  worktree: Worktree,
  listed: boolean,
  everyTab = false
): readonly Tab[] {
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
  const agent = useAppStoreEntry(
    'tabsByWorktree',
    tabs.length && !everyTab ? worktree.id : null,
    (terminals) => holdsAgent(tabs, terminals)
  )
  const hidden = everyTab ? tabs.some(({ contentType }) => contentType === 'room') : agent
  return hidden ? NO_TABS : tabs
}
