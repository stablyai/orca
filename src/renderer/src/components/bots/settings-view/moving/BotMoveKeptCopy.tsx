// What a moved bot's old computer keeps. It can't be started there; the bot can only move back.
import { useState } from 'react'
import { Laptop, Server, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '#shared/bot-types'
import type { BotMoveProgress } from '#shared/bots/moving/bot-move'
import { SettingsInsetGroup, SettingsInsetRow } from '../BotSettingsRows'
import { useBotMoveComputerName } from './bot-move-computer-name'

const THIS_YEAR = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } as const
const OTHER_YEAR = { ...THIS_YEAR, year: 'numeric' } as const

function keptAtText(at: number, locale: string, now = Date.now()): string {
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
  return uiDateTimeFormat(sameYear ? THIS_YEAR : OTHER_YEAR, locale).format(at)
}

/** Still away is no error: the row that says so stays. */
async function reachAgain(hostId: Bot['hostId'], server: string | null): Promise<void> {
  try {
    if (server !== null) {
      await appStoreActions.refreshRuntimeEnvironmentStatus(server, undefined, { force: true })
    }
    await refreshBotHost(hostId)
  } catch (error) {
    console.warn('[bots] a moved bot’s computer is still away:', error)
  }
}

export function BotMoveKeptCopy({
  bot,
  move,
  offline,
  onMoveBack
}: {
  bot: Bot
  move: BotMoveProgress
  /** The bot's computer can't be reached, so nothing can confirm that it stopped there. */
  offline: boolean
  onMoveBack?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const nameOf = useBotMoveComputerName()
  const [retrying, setRetrying] = useState(false)
  const { from, to, keptAt } = move
  if (keptAt === undefined) {
    return null
  }
  const retry = () => {
    setRetrying(true)
    void reachAgain(bot.hostId, to).then(() => setRetrying(false))
  }
  return (
    <SettingsInsetGroup
      title={t('bots.move.kept', 'Original computer')}
      foot={t(
        'bots.move.keptFoot',
        'The bot runs on one computer only. Moving it back brings the latest along.'
      )}
    >
      <SettingsInsetRow
        icon={from === null ? <Laptop /> : <Server />}
        title={nameOf(from, move.fromName)}
        detail={t('bots.move.keptDetail', 'Off, kept as of {{date}}', {
          date: keptAtText(keptAt, locale)
        })}
        end={
          onMoveBack ? (
            <Button size="xs" variant="outline" disabled={offline} onClick={onMoveBack}>
              {t('bots.move.back', 'Move back')}
            </Button>
          ) : undefined
        }
      />
      {onMoveBack && offline ? (
        <SettingsInsetRow
          icon={<TriangleAlert className="text-status-warning-text" />}
          title={t('bots.move.backBlocked', 'Can’t move back yet')}
          detail={t(
            'bots.move.backBlockedDetail',
            '{{computer}} has to be reachable to confirm it stopped',
            { computer: nameOf(to, move.toName) }
          )}
          wrapDetail
          end={
            <Button size="xs" variant="outline" disabled={retrying} onClick={retry}>
              {t('bots.move.retry', 'Retry now')}
            </Button>
          }
        />
      ) : null}
    </SettingsInsetGroup>
  )
}
