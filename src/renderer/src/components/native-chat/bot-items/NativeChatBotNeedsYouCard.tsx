import { ArrowUpRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { buttonVariants } from '@/components/ui/button'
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
import { useBotItemLiveRead } from './bot-item-live-read'

const ROW_CONTROL_SELECTOR =
  'button, a, input, select, textarea, summary, [contenteditable], [tabindex], [role="button"], [role="link"], [role="menu"], [role="menuitem"]'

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
  return (
    <div
      data-bot-needs-you=""
      role={openItem ? 'button' : undefined}
      tabIndex={openItem ? 0 : undefined}
      className={cn(
        'flex items-center gap-2 py-1',
        openItem &&
          'cursor-pointer rounded-md select-text hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
      )}
      onClick={(event) => {
        if (
          !openItem ||
          event.defaultPrevented ||
          !(event.target instanceof Element) ||
          event.target.closest(ROW_CONTROL_SELECTOR) !== event.currentTarget
        ) {
          return
        }
        const selection = event.currentTarget.ownerDocument.getSelection()
        if (
          selection &&
          !selection.isCollapsed &&
          selection.getRangeAt(0).intersectsNode(event.currentTarget)
        ) {
          return
        }
        openItem()
      }}
      onKeyDown={(event) => {
        if (
          openItem &&
          !event.defaultPrevented &&
          event.target === event.currentTarget &&
          (event.key === 'Enter' || event.key === ' ')
        ) {
          event.preventDefault()
          if (!event.repeat) {
            openItem()
          }
        }
      }}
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
          waiting ? 'text-chat-foreground-strong' : 'text-chat-foreground'
        )}
      >
        {botItemQuestionLine(item.question) || item.question}
      </p>
      {!openItem ? null : waiting ? (
        <span className={buttonVariants({ size: 'xs', variant: 'outline' })}>{openLabel}</span>
      ) : (
        <ArrowUpRight className="m-1.5 size-3 shrink-0" aria-hidden />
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
