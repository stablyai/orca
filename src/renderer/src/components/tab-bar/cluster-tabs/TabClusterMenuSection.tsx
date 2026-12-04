import { Group, Ungroup } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { tabClusterRuns } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster-runs'
import { findGroupForTab, findTabAndWorktree } from '../../../store/slices/tabs/tab-group-state'

/** Join/leave group items shared by terminal, editor and browser tab menus. */
export function TabClusterMenuSection({
  unifiedTabId,
  groupId
}: {
  unifiedTabId: string
  groupId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const state = useAppStore.getState()
  const found = findTabAndWorktree(state.unifiedTabsByWorktree, unifiedTabId)
  // Preview tabs are replaced on the next open; grouping them would strand the group.
  if (!found || found.tab.isPinned || found.tab.isPreview) {
    return null
  }
  const group = findGroupForTab(state.groupsByWorktree, found.worktreeId, groupId)
  if (!group) {
    return null
  }
  const tabs = state.unifiedTabsByWorktree[found.worktreeId] ?? []
  const cluster = found.tab.cluster
  const otherRuns = tabClusterRuns(group.tabOrder, tabs).filter(
    (run) => run.cluster.id !== cluster?.id
  )

  return (
    <>
      {cluster ? (
        <>
          <ContextMenuItem
            onSelect={() => useAppStore.getState().toggleTabClusterCollapsed(unifiedTabId)}
          >
            <Group className="size-3.5" />
            {cluster.collapsed
              ? t('components.tab.bar.TabClusterMenu.expandGroup', 'Expand "{{name}}"', {
                  name: cluster.name
                })
              : t('components.tab.bar.TabClusterMenu.collapseGroup', 'Collapse "{{name}}"', {
                  name: cluster.name
                })}
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => useAppStore.getState().setTabCluster(unifiedTabId, null)}
          >
            <Ungroup className="size-3.5" />
            {t('components.tab.bar.TabClusterMenu.remove', 'Remove from Group')}
          </ContextMenuItem>
        </>
      ) : (
        <ContextMenuItem onSelect={() => useAppStore.getState().createTabCluster(unifiedTabId)}>
          <Group className="size-3.5" />
          {t('components.tab.bar.TabClusterMenu.new', 'New Group with Tab')}
        </ContextMenuItem>
      )}
      {otherRuns.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Group className="size-3.5" />
            {t('components.tab.bar.TabClusterMenu.addTo', 'Add to Group')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-44">
            {otherRuns.map((run) => (
              <ContextMenuItem
                key={run.cluster.id}
                onSelect={() => useAppStore.getState().setTabCluster(unifiedTabId, run.cluster)}
              >
                <span
                  aria-hidden
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: run.cluster.color }}
                />
                <span className="truncate">{run.cluster.name}</span>
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
    </>
  )
}
