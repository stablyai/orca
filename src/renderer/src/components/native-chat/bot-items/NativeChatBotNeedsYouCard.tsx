import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useBotForWorkspace, useBotGroupForWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { BotItemStatusIcon } from '@/components/bots/items/BotItemStatusIcon'
import { useBotItemStatusName } from '@/components/bots/items/bot-item-status-name'
import { isBotItemsReadCurrent, useBotItems } from '@/components/bots/items/use-bot-items'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import type { BotItem, BotItemStatus } from '../../../../../shared/bots/bot-items'
import type { NativeChatBotAskedItem } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'

// Ask only while a current item list says the item still asks this same question; a behind read keeps the note.
export function NativeChatBotNeedsYouCards({
  items,
  ownerBotId
}: {
  items: readonly NativeChatBotAskedItem[]
  ownerBotId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const worktreeId = useNativeChatVisualOwner()?.worktreeId ?? null
  const bot = useBotForWorkspace(worktreeId)
  const group = useBotGroupForWorkspace(bot ? null : worktreeId)
  const home = bot ?? group
  const statusName = useBotItemStatusName()
  const read = useBotItems(bot).read
  const live = bot && read && isBotItemsReadCurrent(bot, read) ? read.items : null
  const liveByUid = useMemo(() => {
    const byUid = new Map<string, BotItem>()
    for (const item of live ?? []) {
      byUid.set(item.uid, item)
    }
    return byUid
  }, [live])
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => {
        const asked = liveByUid.get(item.uid)
        // The note can name a question the item has since closed, so the item's current question must agree.
        const asking =
          !asked ||
          (asked.status === 'needs_you' &&
            (item.questionId === undefined || asked.question?.eventId === item.questionId))
        const status: BotItemStatus = asking ? 'needs_you' : (asked?.status ?? 'needs_you')
        return (
          <div
            key={item.questionId ?? item.uid}
            data-bot-needs-you={asking ? '' : undefined}
            className="flex items-center gap-2 py-1"
          >
            {asking ? (
              <span className="shrink-0 rounded-full bg-agent-question/[0.12] px-1.5 py-px text-xs font-medium text-agent-question-text dark:text-agent-question">
                {t('components.native-chat.needsYou.tag', 'Needs you')}
              </span>
            ) : (
              <span className="flex shrink-0 items-center gap-1 rounded-full bg-foreground/[0.06] px-1.5 py-px text-xs font-medium text-muted-foreground">
                <BotItemStatusIcon status={status} />
                {statusName(status)}
              </span>
            )}
            <p
              title={item.question}
              className={cn(
                'min-w-0 grow truncate text-sm',
                asking ? 'text-chat-foreground-strong' : 'text-muted-foreground'
              )}
            >
              {botItemQuestionLine(item.question) || item.question}
            </p>
            {home ? (
              <Button
                type="button"
                size="xs"
                variant={asking ? 'outline' : 'ghost-muted'}
                className="shrink-0"
                onClick={() => openBotItem(home, item.uid, ownerBotId)}
              >
                {t('components.native-chat.needsYou.open', 'Open')}
              </Button>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
