// The Computer page's part in moving a bot: the button on its computer's row and what opens under it.
import { useState } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '#shared/bot-types'
import type { BotMoveProgress } from '#shared/bots/moving/bot-move'
import { BotMoveKeptCopy } from './BotMoveKeptCopy'
import { BotMovePicker } from './BotMovePicker'
import { BotMoveStatus } from './BotMoveStatus'
import { botMoveComputerOf, isBotMoveActive, useBotMove } from './bot-move-watch'

type BotMoveControls = {
  /** The computer row's second line while the bot moves, and once it has. */
  detail?: React.ReactNode
  button?: React.ReactNode
  section: React.ReactNode
}

export function useBotMoveControls(bot: Bot): BotMoveControls {
  const t = useTranslate()
  const move = useBotMove(bot)
  const shared = useSharedBotHostOf(bot.hostId)
  const offline = useBotHostOffline(bot.hostId)
  const [picking, setPicking] = useState<'computer' | 'back' | null>(null)
  const from = botMoveComputerOf(bot.hostId)
  if (move && isBotMoveActive(move)) {
    return {
      detail: t('bots.move.paused', 'Work is paused during the move'),
      section: <BotMoveStatus bot={bot} move={move} />
    }
  }
  // The pairings that carry a move are the desktop app's, and only the bot's owner moves it.
  const canMove = from !== undefined && !shared && !bot.move && !isPairedWebClientWindow()
  const detail = move ? <MovedDetail bot={bot} move={move} offline={offline} /> : undefined
  if (canMove && (picking === 'computer' || (picking === 'back' && move))) {
    return {
      detail,
      section: (
        <BotMovePicker
          bot={bot}
          from={from}
          back={picking === 'back' && move ? move : undefined}
          onClose={() => setPicking(null)}
        />
      )
    }
  }
  return {
    detail,
    button:
      canMove && !(move && offline) ? (
        <Button size="xs" variant="outline" onClick={() => setPicking('computer')}>
          {t('bots.move.openPicker', 'Move…')}
        </Button>
      ) : undefined,
    section: move ? (
      <>
        <BotMoveStatus bot={bot} move={move} />
        <BotMoveKeptCopy
          bot={bot}
          move={move}
          offline={offline}
          onMoveBack={canMove && !move.back ? () => setPicking('back') : undefined}
        />
      </>
    ) : null
  }
}

function MovedDetail({
  bot,
  move,
  offline
}: {
  bot: Bot
  move: BotMoveProgress
  offline: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (offline) {
    return <span className="text-status-warning-text">{t('bots.offline', 'Offline')}</span>
  }
  const text = move.back
    ? bot.paused
      ? t('bots.move.movedBack', 'Moved back')
      : t('bots.move.doneBack', 'Moved back and running')
    : bot.paused
      ? t('bots.move.moved', 'Moved')
      : t('bots.move.done', 'Moved and running')
  return <span className="text-status-success">{text}</span>
}

/** The Computer row's value: its name, or that the bot is on its way. */
export function useBotComputerRowValue(bot: Bot, computer: string): string {
  const t = useTranslate()
  return isBotMoveActive(useBotMove(bot)) ? t('bots.move.movingShort', 'Moving…') : computer
}
