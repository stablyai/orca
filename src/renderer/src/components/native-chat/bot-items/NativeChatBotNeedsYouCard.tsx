import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useBotForWorkspace, useBotGroupForWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import type { NativeChatBotAskedItem } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'

export function NativeChatNeedsYouTag({ className }: { className?: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      className={cn(
        'shrink-0 rounded-full bg-agent-question/[0.12] px-1.5 py-px text-xs font-medium text-agent-question-text dark:text-agent-question',
        className
      )}
    >
      {t('components.native-chat.needsYou.tag', 'Needs you')}
    </span>
  )
}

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
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => (
        <div
          key={item.questionId ?? item.uid}
          data-bot-needs-you=""
          className="flex items-center gap-2 py-1"
        >
          <NativeChatNeedsYouTag />
          <p
            title={item.question}
            className="min-w-0 grow truncate text-sm text-chat-foreground-strong"
          >
            {botItemQuestionLine(item.question) || item.question}
          </p>
          {home ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="shrink-0"
              onClick={() => openBotItem(home, item.uid, ownerBotId)}
            >
              {t('components.native-chat.needsYou.open', 'Open')}
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  )
}
