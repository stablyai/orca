import { useState } from 'react'
import { CopyTabIdMenuItem } from '@/components/tab-bar/pane-actions/CopyTabIdMenuItem'
import { ContextMenuSeparator } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { resolveAgentRowMenuTab } from '../../workspace-actions/context-menu/agent-row-menu-target'
import type { SidebarThread } from '../thread-record'

/** What the menu offers for the tab a thread is open in; the same items as an agent row's menu on a card. */
export function OpenThreadMenuItems({
  thread
}: {
  thread: SidebarThread
}): React.JSX.Element | null {
  const t = useTranslate()
  const [reference] = useState(() =>
    resolveAgentRowMenuTab(useAppStore.getState(), thread.worktree.id, thread)
  )
  if (!reference) {
    return null
  }
  return (
    <>
      <ContextMenuSeparator />
      <CopyTabIdMenuItem
        menuKind="context"
        reference={reference}
        label={t('components.sidebar.agentRowMenu.copyId', 'Copy ID')}
      />
    </>
  )
}
