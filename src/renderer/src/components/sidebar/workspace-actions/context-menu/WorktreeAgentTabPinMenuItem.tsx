import { Pin, PinOff } from 'lucide-react'
import { useBotForChatTab } from '@/components/bots/bot-workspace'
import { withLayoutOwnerTabProps } from '@/components/tab-bar/model/tab-bar-layout-owner-props'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeRuleApplies } from '@/lib/bot-host-status'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { useAppStore } from '@/store'
import { isBotHomeTab, isBotSideChatTab } from '../../../../../../shared/bots/bot-home-tab'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'

export function WorktreeAgentTabPinMenuItem({
  worktreeId,
  rowTabId,
  disabled
}: {
  worktreeId: string
  rowTabId: string
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const tab = useAppStore((state) =>
    state.unifiedTabsByWorktree[worktreeId]?.find(
      (item) =>
        (item.contentType === 'agent-session' && item.id === rowTabId) ||
        (item.contentType === 'terminal' && item.entityId === rowTabId)
    )
  )
  const bot = useBotForChatTab(
    tab?.contentType === 'agent-session' ? worktreeId : null,
    tab?.executionHostId
  )
  const homeRule = useBotHomeRuleApplies(bot)
  const ruledSideChat = useAppStore(
    (state) =>
      homeRule &&
      tab != null &&
      isBotSideChatTab(tab, bot, hostlessChatsAreLocal(state, worktreeId))
  )
  if (!tab || isBotHomeTab(tab, bot) || (ruledSideChat && !tab.isPinned)) {
    return null
  }

  function togglePin(tabId: string, isPinned: boolean): void {
    const { pinTab, unpinTab, makePreviewFilePermanent } = useAppStore.getState()
    const togglePinned = (): void => (isPinned ? unpinTab(tabId) : pinTab(tabId))
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      withLayoutOwnerTabProps(
        { togglePinned, makePreviewFilePermanent },
        () => worktreeId
      ).togglePinned({ unifiedTabId: tabId, isPinned })
    } else {
      togglePinned()
    }
  }

  return (
    <DropdownMenuItem onSelect={() => togglePin(tab.id, tab.isPinned === true)} disabled={disabled}>
      {tab.isPinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
      {tab.isPinned
        ? t('auto.components.tab.bar.SortableTabContextMenu.417722e9c2', 'Unpin Tab')
        : t('auto.components.tab.bar.SortableTabContextMenu.60f958ec75', 'Pin Tab')}
    </DropdownMenuItem>
  )
}
