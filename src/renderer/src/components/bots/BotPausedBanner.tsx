import React, { useState } from 'react'
import { ArrowRightLeft, Pause } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import { botTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { Bot } from '../../../../shared/bot-types'
import { botErrorMessage } from './bot-presentation'

/** Across the top of a paused or migrated bot's page until resumed or checklist dismissed. */
export function BotPausedBanner({
  bot,
  ...rest
}: { bot: Bot } & React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  const t = useTranslate()
  const [resuming, setResuming] = useState(false)
  const [dismissing, setDismissing] = useState(false)
  const move = bot.move
  const fenced = Boolean(move && move.phase !== 'moved-here')

  const resume = (): void => {
    setResuming(true)
    updateBot(bot, { paused: false })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setResuming(false))
  }

  const dismissChecklist = (): void => {
    setDismissing(true)
    callRuntimeRpc(botTarget(bot), 'bots.move.dismissChecklist', { botId: bot.id })
      .then(() => refreshBotHost(bot.hostId))
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setDismissing(false))
  }

  if (move && move.phase === 'moved-here' && !move.checklistDismissedAt && !bot.paused) {
    return (
      <div
        role="status"
        data-bot-paused-banner=""
        {...rest}
        className="flex shrink-0 items-center gap-2.5 border-b border-status-warning-border bg-status-warning-background py-1.5 pr-2 pl-3 text-xs"
      >
        <ArrowRightLeft className="size-4 shrink-0 text-status-warning" aria-hidden="true" />
        <p className="min-w-0 flex-1 font-medium text-foreground">
          {t(
            'bots.movedHere.banner',
            'Moved from {{computer}}. Review sign-ins, local secrets, workspace links, and disabled automations in Settings › Computer.',
            { computer: move.peerComputerName }
          )}
        </p>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={dismissing}
          onClick={dismissChecklist}
        >
          {t('bots.move.dismissChecklist', 'Dismiss')}
        </Button>
      </div>
    )
  }

  const fencedMessage =
    move?.phase === 'moved'
      ? t(
          'bots.moved.banner',
          'Moved to {{computer}}. Open this bot there, or delete this retired copy in Settings › Computer.',
          { computer: move.peerComputerName }
        )
      : move?.phase === 'confirming' || move?.phase === 'uncertain'
        ? t(
            'bots.moveUncertain.banner',
            'Move with {{computer}} needs final confirmation in Settings › Computer before running here.',
            { computer: move.peerComputerName }
          )
        : move?.phase === 'paused-moving'
          ? t(
              'bots.moving.banner',
              'Paused while moving to {{computer}}. Finish or restore in Settings › Computer.',
              { computer: move.peerComputerName }
            )
          : null

  return (
    <div
      role="status"
      data-bot-paused-banner=""
      {...rest}
      className="flex shrink-0 items-center gap-2.5 border-b border-status-warning-border bg-status-warning-background py-1.5 pr-2 pl-3 text-xs"
    >
      {fenced ? (
        <ArrowRightLeft className="size-4 shrink-0 text-status-warning" aria-hidden="true" />
      ) : (
        <Pause className="size-4 shrink-0 text-status-warning" aria-hidden="true" />
      )}
      <p className="min-w-0 flex-1 font-medium text-foreground">
        {fencedMessage ??
          t('bots.paused.banner', 'Paused. Nothing runs for you until you turn it back on.')}
      </p>
      {!fenced ? (
        <Button type="button" variant="outline" size="xs" disabled={resuming} onClick={resume}>
          {t('bots.paused.resume', 'Resume')}
        </Button>
      ) : null}
    </div>
  )
}
