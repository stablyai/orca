import { AppWindow, ListX, PanelRightClose } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { hasUnsentBrowserNotes } from '@/store/slices/browser/annotations/browser-page-annotation'
import { useTabGroupTabCloseCommands } from '../../tab-group/workspace-model/useTabGroupTabCloseCommands'
import { useBulkTabCloseConfirmation } from '../../terminal/tab-lifecycle/use-bulk-tab-close-confirmation'

function canCloseBrowserTab(state: AppState, tab: Tab): boolean {
  return (
    tab.contentType === 'browser' && !tab.isPinned && !hasUnsentBrowserNotes(state, tab.entityId)
  )
}

export function MoreTabCloseMenu({
  worktreeId,
  hasTabsToRight,
  onCloseToRight
}: {
  worktreeId: string
  hasTabsToRight: boolean
  onCloseToRight: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirmBulkClose = useBulkTabCloseConfirmation()
  const { closeMany } = useTabGroupTabCloseCommands({ worktreeId })
  const hasBrowserTabs = useAppStore((state) =>
    state.unifiedTabsByWorktree[worktreeId]?.some((tab) => canCloseBrowserTab(state, tab))
  )

  function selectBrowserTabs(): string[] {
    const state = useAppStore.getState()
    return (state.unifiedTabsByWorktree[worktreeId] ?? [])
      .filter((tab) => canCloseBrowserTab(state, tab))
      .map((tab) => tab.id)
  }

  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger disabled={!hasTabsToRight && !hasBrowserTabs}>
        <ListX className="size-3.5" />
        {t('components.tab.bar.bulkClose.more', 'More Close Actions')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent animation="none">
        <ContextMenuItem disabled={!hasTabsToRight} onSelect={onCloseToRight}>
          <PanelRightClose className="size-3.5" />
          {t('components.tab.bar.bulkClose.toRight', 'Close Tabs to the Right')}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!hasBrowserTabs}
          onSelect={() => confirmBulkClose('browsers', selectBrowserTabs, closeMany)}
        >
          <AppWindow className="size-3.5" />
          {t('components.tab.bar.bulkClose.allBrowsers', 'Close All Browser Tabs')}
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
