import { useContext } from 'react'
import { Ellipsis, Palette, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import { chatFoldSummary, chatRunningCount } from '#shared/bots/chat-tree/bot-chat-tree'
import type { BotOthersWorkScope } from '#shared/bots/sharing/bot-others-work'
import type { BotSidebarChatView } from '#shared/bots/sidebar/bot-sidebar-tree'
import { countBotChatAsks } from '../chats/use-bot-chat-asks'
import { BotNeedsYouBadge } from '../needs-you/BotNeedsYouBadge'
import { BOT_ROW_END_CLASS_NAME, BotRowText } from '../sidebar/rows/BotRowText'
import { BotChatFolderMenuContext } from './BotChatFolderProvider'
import { FolderGlyph } from './BotFolderMenu'
import type { BotFolder } from './bot-sidebar-folders'

function FolderActions({ folder, context = false }: { folder: BotFolder; context?: boolean }) {
  const t = useTranslate()
  const menu = useContext(BotChatFolderMenuContext)
  const Item = context ? ContextMenuItem : DropdownMenuItem
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator
  return (
    <>
      <Item onSelect={() => menu?.edit({ kind: 'rename', folder })}>
        <Pencil />
        {t('bots.folders.rename', 'Rename folder')}
      </Item>
      <Item onSelect={() => menu?.edit({ kind: 'icon', folder })}>
        <Palette />
        {t('bots.folders.icon', 'Change icon')}
      </Item>
      <Separator />
      <Item variant="destructive" onSelect={() => menu?.edit({ kind: 'delete', folder })}>
        <Trash2 />
        {t('bots.folders.delete', 'Delete folder')}
      </Item>
    </>
  )
}

/** Heads one folder of a bot's chats. Folded, it says what waits on the owner and runs inside. */
export function BotChatFolderRow({
  bot,
  folder,
  views,
  others,
  onToggle
}: {
  bot: Bot
  folder: BotFolder
  views: readonly BotSidebarChatView<unknown>[]
  others: BotOthersWorkScope | null
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const hidden = folder.folded ? views : []
  const waiting = hidden.reduce((sum, view) => sum + countBotChatAsks(bot, view, others), 0)
  const running = hidden.reduce(
    (sum, { chat, trailing }) =>
      sum +
      Number(chat.live === 'replying') +
      (trailing?.kind === 'summary' ? trailing.counts.running : chatRunningCount(chat)),
    0
  )
  const unread = hidden.some(({ chat }) => chat.unread)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-bot-chat-folder={folder.id}
          className={cn(
            'flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md pl-1 text-xs text-muted-foreground worktree-sidebar-card-hover',
            BOT_ROW_END_CLASS_NAME.line
          )}
          onClick={onToggle}
        >
          <FolderGlyph folder={folder} className="size-3 text-xs" />
          <BotRowText
            value={running ? chatFoldSummary(t, { waiting: 0, running }) : null}
            badge={waiting ? <BotNeedsYouBadge count={waiting} /> : null}
            fold={{ open: !folder.folded }}
            menu={
              // Menu clicks bubble here through the portal; they must not fold the folder.
              <div onClick={(event) => event.stopPropagation()}>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost-on-accent"
                      size="icon-xs"
                      aria-label={t('bots.folders.options', 'Options for {{name}}', {
                        name: folder.name
                      })}
                    >
                      <Ellipsis />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <FolderActions folder={folder} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            }
          >
            <button
              type="button"
              aria-expanded={!folder.folded}
              className={cn(
                'pointer-events-none min-w-0 truncate rounded-sm text-left text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                unread && 'font-semibold'
              )}
            >
              {folder.name}
              {unread && <span className="sr-only">{t('bots.chats.unread', 'Unread')}</span>}
            </button>
          </BotRowText>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent onClick={(event) => event.stopPropagation()}>
        <FolderActions folder={folder} context />
      </ContextMenuContent>
    </ContextMenu>
  )
}
