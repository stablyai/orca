import { Check } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { useBotForWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import type { NativeChatBotQuestionCard } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'

export function NativeChatBotNeedsYouCards({
  items
}: {
  items: readonly NativeChatBotQuestionCard[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const bot = useBotForWorkspace(useNativeChatVisualOwner()?.worktreeId ?? null)
  if (!bot) {
    return null
  }
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => {
        const key = item.questionId ?? item.uid
        if (item.kind === 'answered') {
          return (
            <div
              key={key}
              data-bot-needs-you-settled=""
              className="flex h-6 min-w-0 items-center gap-1.5 text-sm text-chat-foreground-faint"
            >
              <Check aria-hidden className="size-3.5 shrink-0" />
              <span className="shrink-0 font-medium text-chat-foreground">{bot.name}</span>
              <span className="min-w-0 truncate">
                {botItemQuestionLine(item.question)}
                {' · '}
                {t('components.native-chat.needsYou.youAnswered', 'You: {{answer}}', {
                  answer: botItemQuestionLine(item.answer)
                })}
              </span>
            </div>
          )
        }
        const open = item.kind === 'open'
        return (
          <div
            key={key}
            data-bot-needs-you={open ? '' : undefined}
            className={cn(
              'rounded-lg border px-2.5 py-2',
              open ? 'border-agent-question/45 bg-agent-question/[0.04]' : 'border-border'
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <BotAvatar bot={bot} className="size-4 shrink-0 rounded-sm border-0 text-3xs" />
              <span className="min-w-0 truncate text-sm font-medium text-chat-foreground">
                {bot.name}
              </span>
              {open ? (
                <span className="ml-auto flex shrink-0 items-center gap-1 rounded-full bg-agent-question/[0.12] px-1.5 py-px text-xs font-medium text-agent-question-text dark:text-agent-question">
                  <span aria-hidden className="size-1.5 rounded-full bg-agent-question" />
                  {t('components.native-chat.needsYou.tag', 'Needs you')}
                </span>
              ) : null}
            </div>
            <p className="mt-1 line-clamp-2 whitespace-pre-line pl-5.5 text-sm text-chat-foreground-strong">
              {item.question}
            </p>
            <div className="mt-1.5 pl-5.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => openBotItem(bot, item.uid)}
              >
                {open
                  ? t('components.native-chat.needsYou.reply', 'Reply')
                  : t('components.native-chat.needsYou.openItem', 'Open item')}
              </Button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
