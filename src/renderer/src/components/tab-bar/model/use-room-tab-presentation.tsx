import { Monitor } from 'lucide-react'
import { isLinkedChat } from '@/lib/agent-session/linked-chat-reference'
import { BotGroupTabIcon, useBotGroupTabInfo } from '../../bots/BotGroupTabIcon'
import { botGroupRoomSessions } from '@/lib/bot-group-room-sessions'
import { renameBotGroupRoom } from '@/lib/bot-group-room-rename'
import { botGroupRenameErrorMessage } from '../../bots/bot-presentation'
import { toast } from 'sonner'
import { terminalTabHasUnreadActivity } from '../terminal-tabs/terminal-tab-activity-status'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Translate } from '@/i18n/use-translate'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

export function useRoomTabPresentation(tab: Tab | null, liveLabel: string, t: Translate) {
  const linked = tab && isLinkedChat(tab)
  const roomId = tab && !linked ? tab.entityId : null
  const { label, members } = useBotGroupTabInfo(roomId, liveLabel, t)
  const unread = useAppStoreFields(
    ['unreadTerminalTabs', 'unreadAgentCompletionPanes'],
    (s) =>
      !!roomId &&
      botGroupRoomSessions(roomId).some((session) =>
        terminalTabHasUnreadActivity({
          terminalTabId: session.id,
          unreadTerminalTabs: s.unreadTerminalTabs,
          unreadAgentCompletionPanes: s.unreadAgentCompletionPanes
        })
      )
  )
  if (!tab) {
    return { label: liveLabel, props: {} }
  }
  if (linked) {
    return {
      label: liveLabel,
      props: { identityIcon: <Monitor className="size-3.5" />, identityDetail: liveLabel }
    }
  }
  return {
    label,
    props: {
      unread,
      identityIcon: <BotGroupTabIcon members={members} />,
      identityDetail: members.length ? members.map((member) => member.name).join(', ') : undefined,
      onSetCustomTitle: (_id: string, name: string | null) => {
        renameBotGroupRoom(tab.entityId, name, tab.customLabel ?? label).catch((error: unknown) =>
          toast.error(botGroupRenameErrorMessage(error))
        )
      }
    }
  }
}
