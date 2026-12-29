import React from 'react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import type { AgentListStatus } from '#shared/agent-status/presentation/agent-list-status'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import type { NotesSendBotChatTarget } from './notes-send-bot-chat-targets'
import { formatTimeAgo } from './notes-send-time-ago'

const CHAT_DOT_STATE: Record<BotChatTreeChat['live'], AgentListStatus> = {
  replying: 'working',
  'needs-you': 'permission',
  idle: 'idle'
}

/** The Bot chats group of the notes menu: nothing at all without a chat to send to, so the menu then
 *  reads exactly as it did before bots could be picked. */
export function BotChatTargetMenuItems({
  targets,
  now,
  disabled,
  onSend
}: {
  targets: readonly NotesSendBotChatTarget[]
  now: number
  disabled: boolean
  onSend: (target: NotesSendBotChatTarget) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (targets.length === 0) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>
        {t('auto.components.editor.ReviewNotesSendMenuContent.botChats', 'Bot chats')}
      </DropdownMenuLabel>
      {targets.map((target) => {
        const { bot, chat } = target
        const title = chat.title.trim() || t('bots.chats.untitled', 'New chat')
        const liveLabel =
          chat.live === 'replying'
            ? t('bots.chats.replying', 'Replying…')
            : chat.live === 'needs-you'
              ? t('bots.chats.waiting', 'Waiting for you')
              : agentStateLabel('idle', t)
        return (
          <DropdownMenuItem
            key={target.key}
            disabled={disabled}
            onSelect={() => onSend(target)}
            title={`${bot.name} · ${title}`}
            className="min-w-[240px] gap-2 rounded-[7px] px-2 py-1.5 text-[12px] leading-5 font-medium"
          >
            <AgentStateDot state={CHAT_DOT_STATE[chat.live]} size="sm" className="shrink-0" />
            <BotAvatar bot={bot} className="size-5" />
            <span className="grid max-w-[300px] min-w-0 flex-1 text-left">
              <span className="truncate">
                <span className="font-normal text-muted-foreground">{bot.name} · </span>
                {title}
              </span>
              <span className="truncate text-[11px] font-normal text-muted-foreground">
                {`${liveLabel} · ${formatTimeAgo(chat.lastActiveAt, now, t)}`}
              </span>
            </span>
          </DropdownMenuItem>
        )
      })}
    </>
  )
}
