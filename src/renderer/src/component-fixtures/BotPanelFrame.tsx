import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import BotActivityPanel from '@/components/bots/panel/BotActivityPanel'
import BotChatsPanel from '@/components/bots/chats/BotChatsPanel'
import { ActivityBarButton } from '@/components/right-sidebar/activity-bar/activity-bar-buttons'
import { useRightSidebarBotActivityItems } from '@/components/right-sidebar/activity-bar/use-right-sidebar-bot-activity-items'

// The sidebar's own shell pulls in node-only panels, so this frames its real tabs and Activity body.
export function BotPanelFrame(): React.JSX.Element {
  const { visibleItems, botBadgeSource } = useRightSidebarBotActivityItems({
    rightSidebarOpen: true
  })
  const tab = useAppStoreKey('rightSidebarTab')
  return (
    <div className="flex min-h-[720px] flex-col border-l border-border bg-sidebar">
      {botBadgeSource}
      <div className="flex h-[36px] min-h-[36px] items-center border-b border-border">
        <div className="flex min-w-0 flex-1 gap-0.5">
          {visibleItems.map((item) => (
            <ActivityBarButton
              key={item.id}
              item={item}
              active={item.id === tab}
              onClick={() => {}}
              layout="top"
            />
          ))}
        </div>
        <span className="sidebar-toggle mr-1">
          <SidebarToggleIcon side="right" size={16} />
        </span>
      </div>
      {tab === 'bot-chats' ? <BotChatsPanel /> : <BotActivityPanel />}
    </div>
  )
}
