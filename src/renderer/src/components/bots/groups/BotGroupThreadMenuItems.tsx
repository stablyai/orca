import { MessageSquare, Users } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu'
import {
  BotGroupRoomUnavailableError,
  openBotGroup,
  selectActiveBotGroupRoomId
} from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botErrorMessage } from '../core/bot-presentation'

/** The group's rooms, the original first, with the one in front checked. */
export function BotGroupThreadMenuItems({
  group,
  offline
}: {
  group: BotGroup
  offline: boolean
}): React.JSX.Element {
  const active = useAppStoreFields(
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    selectActiveBotGroupRoomId
  )
  return (
    <DropdownMenuRadioGroup
      value={active ?? ''}
      onValueChange={(roomId) =>
        void openBotGroup(group, roomId).catch((error: unknown) => {
          const unavailable = error instanceof BotGroupRoomUnavailableError ? error : null
          if (!unavailable?.userNotified) {
            toast.error(unavailable?.message ?? botErrorMessage(error))
          }
        })
      }
    >
      <DropdownMenuRadioItem value={group.id} indicator="check" disabled={offline}>
        <Users />
        <span className="truncate">{group.name}</span>
      </DropdownMenuRadioItem>
      {group.threads?.map((thread) => (
        <DropdownMenuRadioItem
          key={thread.id}
          value={thread.id}
          indicator="check"
          disabled={offline}
        >
          <MessageSquare />
          <span className="truncate">{botGroupRoomLabel(group, thread.id)}</span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}
