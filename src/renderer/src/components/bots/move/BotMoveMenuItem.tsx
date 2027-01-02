import { MonitorUp } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import { useBotMoveComputers } from './bot-move-computers'
import { canCancelBotMove, cancelBotMove, useBotMoveRun } from './bot-move-runs'
import { useMoveBot } from './use-move-bot'
import { useMovesBots } from './use-moves-bots'

/** Nothing where no other computer takes bots. */
export function BotMoveMenuItem({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  const computers = useBotMoveComputers(bot)
  const run = useBotMoveRun(bot, useMovesBots())
  const moveBot = useMoveBot()
  if (run && 'phase' in run.progress) {
    return canCancelBotMove(run.progress) ? (
      <ContextMenuItem onSelect={() => void cancelBotMove(run)}>
        <MonitorUp className="size-3.5" />
        {t('bots.move.cancel', 'Cancel move')}
      </ContextMenuItem>
    ) : null
  }
  if (computers.length === 0) {
    return null
  }
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <MonitorUp className="size-3.5" />
        {t('bots.move.menu', 'Move to computer')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-52">
        {computers.map((computer) => (
          <ContextMenuItem
            key={computer.environmentId ?? 'local'}
            disabled={computer.offline}
            onSelect={() => void moveBot(bot, computer)}
          >
            <span className="min-w-0 flex-1 truncate">{computer.label}</span>
            {computer.offline ? (
              <span className="text-xs text-muted-foreground">
                {t('bots.move.offline', 'Offline')}
              </span>
            ) : null}
          </ContextMenuItem>
        ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
