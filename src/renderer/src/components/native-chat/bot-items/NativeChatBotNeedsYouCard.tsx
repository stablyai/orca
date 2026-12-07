import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotRef } from '@/lib/bot-hosts'
import { Button } from '@/components/ui/button'
import { useBotForWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import type { NativeChatBotAskedItem } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import type { BotItemAskState } from '../../../../../shared/bots/bot-item-question-answers'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { useBotItemAskState } from './use-bot-item-ask-state'

function askTagName(state: BotItemAskState | null, t: Translate): string {
  switch (state) {
    case 'answered':
      return t('bots.items.chat.askState.answered', 'Answered')
    case 'replaced':
      return t('bots.items.chat.askState.replaced', 'Superseded')
    case 'past':
      return t('bots.items.chat.askState.past', 'Earlier question')
    case 'waiting':
    case null:
      return t('components.native-chat.needsYou.tag', 'Needs you')
  }
}

export function NativeChatBotNeedsYouCards({
  items
}: {
  items: readonly NativeChatBotAskedItem[]
}): React.JSX.Element | null {
  const bot = useBotForWorkspace(useNativeChatVisualOwner()?.worktreeId ?? null)
  if (!bot) {
    return null
  }
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => (
        <NeedsYouCard key={item.questionId ?? item.uid} bot={bot} item={item} />
      ))}
    </div>
  )
}

function NeedsYouCard({
  bot,
  item
}: {
  bot: BotRef
  item: NativeChatBotAskedItem
}): React.JSX.Element {
  const t = useTranslate()
  const state = useBotItemAskState(bot, item.uid, item.questionId)
  const open = state === null || state === 'waiting'
  return (
    <div data-bot-needs-you="" className="flex items-start gap-2 py-1">
      <span
        className={cn(
          'mt-0.5 shrink-0 rounded-full px-1.5 py-px text-xs font-medium',
          open
            ? 'bg-agent-question/[0.12] text-agent-question-text dark:text-agent-question'
            : 'bg-muted text-muted-foreground'
        )}
      >
        {askTagName(state, t)}
      </span>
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
  )
}
