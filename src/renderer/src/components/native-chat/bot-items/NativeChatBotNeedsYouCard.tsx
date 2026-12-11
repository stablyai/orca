import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isSameBot, type BotRef } from '@/lib/bot-hosts'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { Button } from '@/components/ui/button'
import { useBotForChat, useBotGroupForWorkspace } from '@/components/bots/bot-workspace'
import { findBotGroupMemberRef } from '@/components/bots/bot-group-members-dialog-roster'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { useBotGroupMembers } from '@/components/bots/use-bot-group-members'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import type { NativeChatBotAskedItem } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import type { BotItemAskState } from '../../../../../shared/bots/bot-item-question-answers'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { useBotItemAskState } from './use-bot-item-ask-state'

function askTagName(state: BotItemAskState, t: Translate): string {
  switch (state) {
    case 'answered':
      return t('bots.items.chat.askState.answered', 'Answered')
    case 'replaced':
      return t('bots.items.chat.askState.replaced', 'Superseded')
    case 'past':
      return t('bots.items.chat.askState.past', 'Earlier question')
    case 'waiting':
      return t('components.native-chat.needsYou.tag', 'Needs you')
  }
}

export function NativeChatBotNeedsYouCards({
  items,
  ownerBotId,
  turnMember
}: {
  items: readonly NativeChatBotAskedItem[]
  ownerBotId?: string
  turnMember?: BotRef
}): React.JSX.Element {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(
    bot ? null : (owner?.worktreeId ?? null),
    owner ? getRuntimeTargetHostId(owner.target) : undefined
  )
  const members = useBotGroupMembers(ownerBotId || turnMember ? group : null)
  const member =
    group && ownerBotId
      ? findBotGroupMemberRef(group, ownerBotId)
      : ((turnMember && members.find((entry) => isSameBot(entry, turnMember))) ?? null)
  const knownOwner = ownerBotId === undefined || bot?.id === ownerBotId || member !== null
  const home = knownOwner ? (bot ?? group) : null
  const itemBot = member ?? bot
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => (
        <NeedsYouCard
          key={item.questionId ?? item.uid}
          bot={knownOwner ? itemBot : null}
          home={home}
          item={item}
          ownerBotId={ownerBotId}
          groupMembers={group ? members : undefined}
        />
      ))}
    </div>
  )
}

function NeedsYouCard({
  bot,
  home,
  item,
  ownerBotId,
  groupMembers
}: {
  bot: BotRef | null
  home: BotRef | null
  item: NativeChatBotAskedItem
  ownerBotId?: string
  groupMembers?: readonly BotRef[]
}): React.JSX.Element {
  const t = useTranslate()
  const read = useBotItemAskState(bot, item.uid, item.questionId, groupMembers)
  const state = item.questionId ? read?.value : 'past'
  return (
    <div data-bot-needs-you="" className="flex items-center gap-2 py-1">
      {state ? (
        <span
          className={cn(
            'shrink-0 rounded-full px-1.5 py-px text-xs font-medium',
            state === 'waiting'
              ? 'bg-agent-question/[0.12] text-agent-question-text dark:text-agent-question'
              : 'bg-muted text-muted-foreground'
          )}
        >
          {askTagName(state, t)}
        </span>
      ) : null}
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
          onClick={() =>
            openBotItem(home, item.uid, {
              ownerBotId,
              ownerHint: groupMembers && bot ? bot : undefined,
              owner: read?.owner
            })
          }
        >
          {t('components.native-chat.needsYou.open', 'Open')}
        </Button>
      ) : null}
    </div>
  )
}
