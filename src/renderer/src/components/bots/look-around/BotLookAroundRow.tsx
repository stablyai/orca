// Look around in the Automations section: looking spins, a failed or usage-limit-stopped look shows as
// trouble, Look now on hover or focus, and its settings in the ⋯ menu.
import { botCodedText } from '#shared/bots/core/bot-failure-copy'
import { useMemo } from 'react'
import { LoaderCircle, RefreshCw, Settings, Eye } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import type { Bot } from '#shared/bot-types'
import { botLookAround, type UpNextState } from '#shared/bots/look-around/bot-look-around'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { BotAutomationCardRow } from '../automations/bot-automation-card'
import { useBotAccess } from '@/lib/bots/use-bot-member-limit'
import { botMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import { everyText, ranText, upcomingAt } from '../automations/bot-upcoming-copy'
import {
  BotPanelRow,
  BotRowIconButton,
  BotRowMoreMenu,
  BotRowStateIcon,
  isBotRowTrouble,
  type BotRowMenuItem,
  type BotRowState
} from '../panel/BotPanelRow'
import { useLooking } from '../automations/BotUpNextSection'
import { usageLimitStopTip } from '../core/BotUsageLimitMark'
import { useBotUsageLimitStops, type BotUsageLimitStop } from '../core/use-bot-usage-limit-stops'
import {
  ICON,
  pausedState,
  pauseResume,
  PauseResumeButton,
  updateBotReporting
} from '../automations/bot-automation-row-controls'

/** The stop of the bot's last look, read from its host's status feed like its chats'. */
function useLastLookStop(bot: Bot, sessionId: string | undefined): BotUsageLimitStop | null {
  const homes = useMemo(() => [folderWorkspaceKey(bot.folderWorkspaceId)], [bot.folderWorkspaceId])
  const stops = useBotUsageLimitStops(bot, homes)
  return sessionId ? (stops.find((stop) => stop.sessionId === sessionId) ?? null) : null
}

export function LookAroundRow({
  bot,
  row,
  state,
  now,
  folded
}: {
  bot: Bot
  row: BotAutomationCardRow
  state: UpNextState | undefined
  now: number
  folded: boolean
}): React.JSX.Element | null {
  // An older host lets a teammate pause it, not open its settings or start a look.
  const canOpen = useBotAccess(bot) !== 'use'
  const canPause = botMemberReason(bot) === null
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const setting = botLookAround(bot)
  const { looking, lookNowClicked } = useLooking(bot, state)
  // Its last look stopped on the usage limit: the stop says so in place of Failed.
  const stop = useLastLookStop(bot, looking ? undefined : state?.lastSessionId)
  // A look already running outlasts its bot's pause.
  const stopped = pausedState(t, setting.on, bot.paused && !looking ? bot : null)
  const rowState: BotRowState | null = stopped
    ? stopped
    : looking
      ? { kind: 'running', label: t('bots.upNext.lookingShort', 'Looking around') }
      : stop
        ? {
            kind: 'alert',
            label: t('bots.upcoming.stopped', 'Stopped'),
            reason: usageLimitStopTip(t, stop, intlLocale)
          }
        : state?.error && !state.running
          ? {
              kind: 'failed',
              label: t('bots.automations.failed', 'Failed'),
              reason: botCodedText(state.error, state.failure, t)
            }
          : null
  if (folded && !isBotRowTrouble(rowState)) {
    return null
  }
  const every = everyText(setting)
  const dueNow = !stopped && !looking && state?.dueNow === true
  // Due or looking, its next is the panel's clock standing in until the host says: no time to say.
  const nextAt = !stopped && !looking && state?.dueNow !== true ? row.nextAt : null
  const name = t('settings.bots.lookAround.title', 'Look around')
  const setOn = (on: boolean): void => updateBotReporting(bot, { lookAround: { on } })
  const toggle = pauseResume(t, setting.on, setOn)
  const lookNow: BotRowMenuItem = {
    icon: <RefreshCw />,
    label: t('bots.upNext.lookNow', 'Look now'),
    onSelect: lookNowClicked,
    disabled: looking
  }
  const settings: BotRowMenuItem = {
    icon: <Settings />,
    label: t('bots.upcoming.lookAroundSettings', 'Look around settings'),
    onSelect: () => openBotSettings(bot, 'look-around')
  }
  return (
    <BotPanelRow
      rowKey={row.key}
      icon={<BotRowStateIcon state={rowState} kind={<Eye className={ICON} />} />}
      title={name}
      state={rowState?.label}
      dimmed={stopped !== null}
      next={nextAt === null ? null : { at: nextAt, now }}
      card={{
        state: dueNow ? { kind: 'note', label: t('bots.upcoming.dueNow', 'Due now') } : rowState,
        facts: [
          nextAt !== null
            ? {
                label: t('bots.automations.next', 'Next'),
                text: `${upcomingAt(nextAt, now)} · ${every}`
              }
            : {
                text:
                  state?.lastLookedAt || !setting.on
                    ? t('bots.upcoming.runsEvery', 'Runs {{every}}', { every })
                    : t('bots.upcoming.lookFirst', 'After your first chat · then {{every}}', {
                        every
                      })
              },
          ...(state?.lastLookedAt ? [{ text: ranText(state.lastLookedAt, now) }] : [])
        ]
      }}
      onOpen={canOpen ? settings.onSelect : undefined}
      actionsShown={looking}
      actions={
        canPause ? (
          <>
            {setting.on && canOpen ? (
              <BotRowIconButton label={lookNow.label} disabled={looking} onClick={lookNowClicked}>
                {looking ? (
                  <AgentWorkingSpinner
                    size={12}
                    classic={<LoaderCircle className="animate-spin" />}
                  />
                ) : (
                  <RefreshCw />
                )}
              </BotRowIconButton>
            ) : (
              <PauseResumeButton item={toggle} />
            )}
            <BotRowMoreMenu
              groups={[
                setting.on && canOpen ? [lookNow, toggle] : [toggle],
                canOpen ? [settings] : []
              ]}
            />
          </>
        ) : undefined
      }
    />
  )
}
