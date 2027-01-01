import { Info } from 'lucide-react'
import { useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../../../shared/bot-types'
import { BotChatsTab } from '../../chats/BotChatsPanel'

export function botRowChatInfoLabel(t: Translate, name: string): string {
  return t('bots.row.chatInfo', 'Show chats for {{name}}', { name })
}

/** The far-right information action on every full Bots row. */
export function BotRowChatInfoPopover({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const label = botRowChatInfoLabel(t, bot.name)
  const panelLabel = t('bots.row.chatInfoPanel', '{{name}} chats', { name: bot.name })
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-bot-row-chat-info=""
          aria-label={label}
          title={label}
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Info className="size-3.5" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        tone="panel"
        aria-label={panelLabel}
        onClick={(event) => event.stopPropagation()}
        className="flex h-[min(36rem,var(--radix-popover-content-available-height))] w-[min(32rem,var(--radix-popover-content-available-width))] min-w-[280px] flex-col p-0"
      >
        <div className="shrink-0 border-b border-border/60 px-4 py-2.5">
          <h2 className="truncate text-sm font-semibold text-foreground">{panelLabel}</h2>
        </div>
        <div className="min-h-0 min-w-0 flex-1">
          <BotChatsTab bot={bot} workspaceId={folderWorkspaceKey(bot.folderWorkspaceId)} />
        </div>
      </PopoverContent>
    </Popover>
  )
}
