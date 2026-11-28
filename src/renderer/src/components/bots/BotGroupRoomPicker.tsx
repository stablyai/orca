import { useRef } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  BotGroupRoomUnavailableError,
  openBotGroupRoom,
  selectActiveBotGroupRoomId
} from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useAppStore } from '@/store'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botErrorMessage } from './bot-presentation'

function GroupRoomChoices({
  group,
  onChoose
}: {
  group: BotGroup
  onChoose: (roomId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const activeRoom = useAppStore(selectActiveBotGroupRoomId)
  const offline = useBotHostOffline(group.hostId)
  const untitled = t('bots.groups.newThreadTab', 'New thread')
  return (
    <>
      {offline && (
        <DropdownMenuLabel>{t('bots.panel.disconnected', 'Disconnected')}</DropdownMenuLabel>
      )}
      <DropdownMenuRadioGroup value={activeRoom ?? ''} onValueChange={onChoose}>
        {[{ id: group.id, title: group.name }, ...(group.threads ?? [])].map((room) => (
          <DropdownMenuRadioItem key={room.id} value={room.id} indicator="check" disabled={offline}>
            <span className="truncate">{room.title ?? untitled}</span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  )
}

export function BotGroupRoomPicker({ group }: { group: BotGroup }): React.JSX.Element {
  const t = useTranslate()
  const chosenRoom = useRef<string | null>(null)
  const count = 1 + (group.threads?.length ?? 0)
  const label = t(
    'components.native-chat.composer.botChatsCount',
    "{{name}}'s chats, {{chatCount}}",
    {
      name: group.name,
      chatCount: count
    }
  )
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost-muted"
              size="xs"
              className="ml-1 my-auto shrink-0 @max-[126px]/tab-strip:hidden"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              aria-label={label}
            >
              <span className="min-w-4 rounded-sm border border-current px-0.5 text-2xs leading-4 tabular-nums">
                {count}
              </span>
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        aria-label={label}
        className="max-w-xs"
        onCloseAutoFocus={(event) => {
          const roomId = chosenRoom.current
          if (!roomId) {
            return
          }
          event.preventDefault()
          chosenRoom.current = null
          const title = botGroupRoomLabel(group, roomId === group.id ? undefined : roomId)
          void openBotGroupRoom(group, roomId, title).catch((error: unknown) => {
            if (!(error instanceof BotGroupRoomUnavailableError && error.userNotified)) {
              toast.error(botErrorMessage(error))
            }
          })
        }}
      >
        <GroupRoomChoices
          group={group}
          onChoose={(roomId) => {
            chosenRoom.current = roomId
          }}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
