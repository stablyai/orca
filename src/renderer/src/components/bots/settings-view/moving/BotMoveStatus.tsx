// A move under way, stopped or done, on the Computer page of either of its bots.
import { useEffect } from 'react'
import { Check, CircleAlert, LoaderCircle, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import {
  BOT_MOVE_STEPS,
  type BotMoveProgress,
  type BotMoveStep
} from '#shared/bots/moving/bot-move'
import { formatBytesOneDecimal } from '#shared/text/format-bytes'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { openBotAutomations } from '../../automations/bot-automation-open'
import { botErrorMessage } from '../../core/bot-presentation'
import { SettingsInsetGroup, SettingsInsetRow } from '../BotSettingsRows'
import { useBotMoveComputerName } from './bot-move-computer-name'
import { botMoveLeftoverText, botMoveStepText } from './bot-move-copy'
import { actOnBotMove, showBotSettingsPage, watchBotMove } from './bot-move-watch'

const act = (move: BotMoveProgress, action: 'retry' | 'cancel' | 'dismiss'): void => {
  actOnBotMove(move.id, action).catch((error: unknown) => toast.error(botErrorMessage(error)))
}

function StepMark({ state }: { state: 'done' | 'on' | 'stopped' | 'next' }): React.JSX.Element {
  return (
    <span aria-hidden className="flex w-4 shrink-0 justify-center [&_svg]:size-3.5">
      {state === 'done' ? (
        <Check className="text-status-success" />
      ) : state === 'on' ? (
        <LoaderCircle className="animate-spin motion-reduce:animate-none" />
      ) : state === 'stopped' ? (
        <TriangleAlert className="text-status-warning-text" />
      ) : (
        <span className="my-1 size-1.5 rounded-full bg-foreground/25" />
      )}
    </span>
  )
}

function MoveSteps({ move }: { move: BotMoveProgress }): React.JSX.Element {
  const nameOf = useBotMoveComputerName()
  const textOf = (step: BotMoveStep) =>
    botMoveStepText(
      step,
      nameOf(move.to, move.toName),
      move.back
        ? {
            ...(move.from === null ? {} : { from: nameOf(move.from, move.fromName) }),
            here: move.to === null
          }
        : {}
    )
  const at = BOT_MOVE_STEPS.indexOf(move.step)
  const percent =
    move.totalBytes > 0 ? Math.min(100, Math.round((move.sentBytes / move.totalBytes) * 100)) : 0
  return (
    <ol className="flex flex-col gap-2 px-3 py-2.5 text-[13px] leading-[18px]">
      {BOT_MOVE_STEPS.map((step, index) => {
        const now = index === at
        return (
          <li
            key={step}
            aria-current={now ? 'step' : undefined}
            className={cn(now ? 'font-medium' : 'text-muted-foreground')}
          >
            <span className="flex items-center gap-2.5">
              <StepMark
                state={index < at ? 'done' : !now ? 'next' : move.error ? 'stopped' : 'on'}
              />
              <span className="min-w-0 flex-1 break-words">{textOf(step)}</span>
              {now && step === 'send' ? (
                <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
                  {formatBytesOneDecimal(move.sentBytes)} / {formatBytesOneDecimal(move.totalBytes)}
                </span>
              ) : null}
            </span>
            {now && step === 'send' ? (
              <Progress
                value={percent}
                aria-label={textOf(step)}
                className="mt-2 ml-6.5 h-[3px] w-auto"
              />
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

function ActiveMove({ bot, move }: { bot: Bot; move: BotMoveProgress }): React.JSX.Element {
  const t = useTranslate()
  const { id: botId, hostId } = bot
  useEffect(() => watchBotMove(move.id, { id: botId, hostId }), [move.id, botId, hostId])
  const computer = useBotMoveComputerName()(move.to, move.toName)
  const { error } = move
  const cancelling = move.state === 'cancelling'
  return (
    <div className="flex flex-col gap-2.5">
      <SettingsInsetGroup
        title={
          move.back
            ? t('bots.move.movingBack', 'Moving back to {{computer}}', { computer })
            : t('bots.move.moving', 'Moving to {{computer}}', { computer })
        }
        foot={
          error
            ? undefined
            : t(
                'bots.move.movingFoot',
                'You can close this page. The move continues after either computer restarts.'
              )
        }
      >
        <MoveSteps move={move} />
        {error ? (
          <SettingsInsetRow
            icon={<TriangleAlert className="text-status-warning-text" />}
            title={
              error.kind === 'connection'
                ? t('bots.move.lost', 'Connection lost')
                : t('bots.move.stopped', 'The move stopped')
            }
            detail={
              error.kind === 'connection'
                ? t(
                    'bots.move.lostDetail',
                    'Progress is saved. It continues when the connection is back.'
                  )
                : error.text
            }
            wrapDetail
          />
        ) : null}
      </SettingsInsetGroup>
      <div className="flex justify-end gap-1.5">
        {move.committed ? null : (
          <Button
            size="xs"
            variant={error ? 'ghost' : 'outline'}
            disabled={cancelling}
            onClick={() => act(move, 'cancel')}
          >
            {cancelling
              ? t('bots.move.cancelling', 'Canceling…')
              : t('bots.move.stop', 'Cancel move')}
          </Button>
        )}
        {error ? (
          <Button size="xs" onClick={() => act(move, 'retry')}>
            {t('bots.move.retry', 'Retry now')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

export function BotMoveStatus({
  bot,
  move
}: {
  bot: Bot
  move: BotMoveProgress
}): React.JSX.Element | null {
  const t = useTranslate()
  if (move.state !== 'done') {
    return <ActiveMove bot={bot} move={move} />
  }
  if (move.leftovers.length === 0) {
    return null
  }
  return (
    <SettingsInsetGroup
      title={t('bots.move.leftToDo', 'Left to do')}
      action={
        <Button size="xs" variant="ghost" onClick={() => act(move, 'dismiss')}>
          {t('bots.move.dismiss', 'Clear')}
        </Button>
      }
    >
      {move.leftovers.map((leftover) => {
        const { title, detail, page } = botMoveLeftoverText(leftover)
        return (
          <SettingsInsetRow
            key={leftover.code}
            icon={<CircleAlert />}
            title={title}
            detail={detail}
            wrapDetail
            end={
              page ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    page === 'automations'
                      ? openBotAutomations({
                          workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
                          name: bot.name,
                          hostId: bot.hostId
                        })
                      : showBotSettingsPage(bot, page)
                  }
                >
                  {t('bots.move.open', 'Open')}
                </Button>
              ) : undefined
            }
          />
        )
      })}
    </SettingsInsetGroup>
  )
}
