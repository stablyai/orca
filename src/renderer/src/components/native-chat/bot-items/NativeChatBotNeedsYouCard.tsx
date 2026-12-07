import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useBotForWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem } from '@/components/bots/items/bot-item-open'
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
  items
}: {
  items: readonly NativeChatBotAskedItem[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const bot = useBotForWorkspace(useNativeChatVisualOwner()?.worktreeId ?? null)
  if (!bot) {
    return null
  }
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => (
        <div
          key={item.questionId ?? item.uid}
          data-bot-needs-you=""
          className="flex items-start gap-2 py-1"
        >
          <NativeChatNeedsYouTag className="mt-0.5" />
          <p className="line-clamp-2 min-w-0 grow whitespace-pre-line text-sm text-chat-foreground-strong">
            {item.question}
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="shrink-0"
            onClick={() => openBotItem(bot, item.uid)}
          >
            {t('components.native-chat.needsYou.open', 'Open')}
          </Button>
        </div>
      ))}
    </div>
  )
}
