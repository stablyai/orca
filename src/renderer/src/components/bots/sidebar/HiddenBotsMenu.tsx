import { Eye, EyeOff } from 'lucide-react'
import { useContext } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { BotAvatar } from '../avatars/BotAvatar'
import { FolderMenuContext } from '../folders/BotFolderMenu'
import { useFolderAttention, type FolderReview } from '../folders/bot-folder-attention'
import { useBotHostLabels } from '../hosts/use-bot-host-label'
import { BotFolderNeedsYou } from '../needs-you/BotFolderNeedsYou'
import type { useBotSidebarList } from './use-bot-sidebar-list'

export function HiddenBotsMenu() {
  const t = useTranslate()
  const pins = useContext(FolderMenuContext)?.pins
  if (!pins?.hidden.size) {
    return null
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <EyeOff />
        {t('bots.visibility.list', 'Hidden bots ({{count}})', { count: pins.hidden.size })}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <HiddenBotItems />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** Keep a way back when the list is empty, and surface decisions without showing the bot row. */
export function HiddenBotsNotice({
  list: { hidden, permissions, arranged },
  collapsed,
  onReview
}: {
  list: ReturnType<typeof useBotSidebarList>
  collapsed: boolean
  onReview: (review: FolderReview) => void
}) {
  const t = useTranslate()
  const { count, waiting } = useFolderAttention(hidden, permissions, true)
  const name = t('bots.visibility.title', 'Hidden bots')
  const badge = count ? (
    <BotFolderNeedsYou name={name} count={count} onPress={() => onReview(waiting())} />
  ) : null
  if (collapsed || (!count && arranged.length)) {
    return badge
  }
  return (
    <div data-hidden-bots="" className="flex shrink-0 items-center gap-1 px-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost-muted" size="menu">
            <EyeOff />
            {name}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <HiddenBotItems />
        </DropdownMenuContent>
      </DropdownMenu>
      {badge}
    </div>
  )
}

function HiddenBotItems() {
  const t = useTranslate()
  const pins = useContext(FolderMenuContext)?.pins
  const bots = pins ? [...pins.hidden] : []
  const labels = useBotHostLabels(bots.map(([, bot]) => bot.hostId))
  return (
    <div className="scrollbar-sleek max-h-80 w-56 overflow-y-auto">
      <DropdownMenuLabel>{t('bots.visibility.show', 'Show in sidebar')}</DropdownMenuLabel>
      {bots.map(([key, bot]) => {
        const host = labels.get(bot.hostId)
        return (
          <DropdownMenuItem key={key} onSelect={() => pins?.setHidden(key, false)}>
            <BotAvatar bot={bot} className="size-5 rounded-md text-xs" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{bot.name}</span>
              {host && <span className="truncate text-xs text-muted-foreground">{host}</span>}
            </span>
            <Eye />
          </DropdownMenuItem>
        )
      })}
    </div>
  )
}
