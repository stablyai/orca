import { Check } from 'lucide-react'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { BotMentionHostBadge } from '@/components/bots/hosts/BotMentionHostBadge'
import { useBotHostLabels } from '@/components/bots/hosts/use-bot-host-label'
import { CommandItem } from '@/components/ui/command'
import { cn } from '@/lib/class-names'
import { botRefKey, isSameBot, type BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { botTargetLabel } from './automation-bot-target-label'

/** The bots the target picker offers, each marked with the paired server it runs on. */
export function AutomationBotTargetOptions({
  bots,
  selectedBot,
  onSelect
}: {
  bots: readonly Pick<Bot, 'id' | 'name' | 'avatar' | 'hostId'>[]
  selectedBot: BotRef | null
  onSelect: (bot: BotRef) => void
}): React.JSX.Element {
  const hostLabels = useBotHostLabels(bots.map((bot) => bot.hostId))
  return (
    <>
      {bots.map((bot) => (
        <CommandItem
          key={botRefKey(bot)}
          value={botRefKey(bot)}
          onSelect={() => onSelect(bot)}
          density="menu"
          className="min-h-9"
        >
          <Check
            className={cn(
              'size-3 text-foreground',
              selectedBot && isSameBot(bot, selectedBot) ? 'opacity-100' : 'opacity-0'
            )}
          />
          <BotAvatar bot={bot} className="size-4 rounded-[4px] text-3xs" />
          <span className="truncate">{botTargetLabel(bot.name)}</span>
          <BotMentionHostBadge label={hostLabels.get(bot.hostId)} />
        </CommandItem>
      ))}
    </>
  )
}
