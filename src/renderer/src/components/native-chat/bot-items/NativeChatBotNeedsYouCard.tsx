import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { BotRef } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import { useBotForChat, useBotGroupForWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { BotItemStatusIcon } from '@/components/bots/items/BotItemStatusIcon'
import { botItemStatusName } from '@/components/bots/items/bot-item-status-name'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import { botItemHostWaitingAsk } from '../../../../../shared/bots/bot-item-question-answers'
import type { NativeChatBotAskedItem } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { NativeChatEventOpenButton } from '../messages/events/NativeChatEventOpenButton'
import { useBotItemLiveRead } from './bot-item-live-read'

/** One asked item: Needs you and Open while the host still waits on this ask; once it does not (an
 *  answer, a newer ask, a close) the item's status and the status row's open icon. */
function NeedsYouRow({
  item,
  home,
  itemBot,
  ownerBotId
}: {
  item: NativeChatBotAskedItem
  home: BotRef | null
  itemBot: BotRef | null
  ownerBotId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const live = useBotItemLiveRead(itemBot, item.uid)
  // An answer to one line of several moves the item on while the ask still waits, so the ask
  // decides, not the status.
  const waiting =
    !live ||
    (item.questionId
      ? botItemHostWaitingAsk(live) === item.questionId
      : live.status === 'needs_you')
  const openLabel = t('components.native-chat.needsYou.open', 'Open')
  const openItem = home ? () => openBotItem(home, item.uid, ownerBotId) : null
  const handleRowClick = openItem
    ? (event: React.MouseEvent<HTMLDivElement>): void => {
        if (event.defaultPrevented) {
          return
        }
        if (
          event.target instanceof Element &&
          event.target.closest('button, a, input, select, textarea, [role="button"]')
        ) {
          return
        }
        const selection = window.getSelection()
        if (selection && selection.toString().length > 0) {
          const row = event.currentTarget
          const anchor = selection.anchorNode
          const focus = selection.focusNode
          if (
            (anchor instanceof Node && row.contains(anchor)) ||
            (focus instanceof Node && row.contains(focus))
          ) {
            return
          }
        }
        openItem()
      }
    : undefined
  return (
    <div
      data-bot-needs-you=""
      className={cn(
        'flex items-center gap-2 py-1',
        openItem &&
          'group/needs-you -mx-1.5 cursor-pointer rounded-md px-1.5 hover:bg-accent/20 has-[:focus-visible]:bg-accent/20'
      )}
      onClick={handleRowClick}
    >
      {waiting ? (
        <span className="shrink-0 rounded-full bg-agent-question/[0.12] px-1.5 py-px text-xs font-medium text-agent-question-text dark:text-agent-question">
          {t('components.native-chat.needsYou.tag', 'Needs you')}
        </span>
      ) : (
        <span className="flex shrink-0 items-center gap-1 py-px text-xs text-muted-foreground">
          {/* A newer ask holds the orange tag; this one's dot stays grey. */}
          <BotItemStatusIcon status={live.status} stale />
          {botItemStatusName(live.status, t)}
        </span>
      )}
      <p
        title={item.question}
        className={cn(
          'min-w-0 grow truncate text-sm',
          waiting
            ? 'text-chat-foreground-strong'
            : cn(
                'text-chat-foreground',
                openItem &&
                  'group-hover/needs-you:text-chat-foreground-strong group-has-[:focus-visible]/needs-you:text-chat-foreground-strong'
              )
        )}
      >
        {botItemQuestionLine(item.question) || item.question}
      </p>
      {!openItem ? null : waiting ? (
        <Button type="button" size="xs" variant="outline" className="shrink-0" onClick={openItem}>
          {openLabel}
        </Button>
      ) : (
        <NativeChatEventOpenButton name={openLabel} onOpen={openItem} />
      )}
    </div>
  )
}

export function NativeChatBotNeedsYouCards({
  items,
  ownerBotId
}: {
  items: readonly NativeChatBotAskedItem[]
  ownerBotId?: string
}): React.JSX.Element {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(bot ? null : (owner?.worktreeId ?? null))
  const home = bot ?? group
  // The bot that owns the items: the note's owner, else this bot's own chat's (a group owns none).
  const itemBot = home && ownerBotId ? { hostId: home.hostId, id: ownerBotId } : bot
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => (
        <NeedsYouRow
          key={item.questionId ?? item.uid}
          item={item}
          home={home}
          itemBot={itemBot}
          ownerBotId={ownerBotId}
        />
      ))}
    </div>
  )
}
