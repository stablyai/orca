// A cloud bot's state at the top of its Settings: draft, on, or paused and why, with Enable and
// Pause for a configure holder. Enabling runs the connector's own checks (team access, an agent
// login, a passing setup check); a refusal says which step to fix.
import React from 'react'
import { CirclePause, CirclePlay, CircleDashed } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { BotView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'

export type CloudBotStatusHandlers = {
  busy: boolean
  /** Asks the connector to turn the bot on; its checks decide. */
  enable?: () => void
  pause?: () => void
}

/** The service whose login a bot of this harness runs on (DESIGN 13.20), as people know it. */
export function cloudBotLoginProvider(agent: string): string {
  return agent === 'codex' ? 'Codex' : 'Claude'
}

function statusCopy(
  bot: Pick<BotView, 'state' | 'pauseReason'>,
  provider: string,
  t: Translate
): {
  title: string
  detail: string
} {
  if (bot.state === 'enabled') {
    return {
      title: t('cloudBots.status.on', 'On'),
      detail: t('cloudBots.status.onDetail', 'Takes requests from its routes and the Orca app')
    }
  }
  if (bot.state === 'draft') {
    return {
      title: t('cloudBots.status.draft', 'Not on yet'),
      detail: t(
        'cloudBots.status.draftDetail',
        'Turn it on once its setup checks pass and it has a {{provider}} login',
        { provider }
      )
    }
  }
  if (bot.state === 'paused') {
    const detail =
      bot.pauseReason === 'setup_required'
        ? t(
            'cloudBots.status.pausedSetup',
            'Its settings changed what the setup checks cover. Run them again, then turn it on.'
          )
        : bot.pauseReason === 'agent_login_needed'
          ? t(
              'cloudBots.status.pausedLogin',
              'Waiting for a member to let it use their {{provider}} login. It turns on by itself then.',
              { provider }
            )
          : bot.pauseReason === 'admission'
            ? t(
                'cloudBots.status.pausedAdmission',
                'Orca Cloud isn’t taking new bot work for this team right now. Turn it on again later.'
              )
            : t('cloudBots.status.pausedAdmin', 'Paused by a teammate who configures it')
    return { title: t('cloudBots.status.paused', 'Paused'), detail }
  }
  return {
    title: t('cloudBots.status.off', 'Turned off'),
    detail: t('cloudBots.status.offDetail', 'It takes no requests')
  }
}

export function CloudBotStatusGroup({
  bot,
  agent,
  handlers
}: {
  bot: Pick<BotView, 'state' | 'pauseReason'>
  /** The bot's harness (`claude`, `codex`): whose login it waits on. */
  agent: string
  handlers: CloudBotStatusHandlers
}): React.JSX.Element {
  const t = useTranslate()
  const copy = statusCopy(bot, cloudBotLoginProvider(agent), t)
  // A login wait ends by itself; the others wait on a configure holder.
  const canEnable =
    handlers.enable &&
    (bot.state === 'draft' || (bot.state === 'paused' && bot.pauseReason !== 'agent_login_needed'))
  const canPause = handlers.pause && bot.state === 'enabled'
  const icon =
    bot.state === 'enabled' ? (
      <CirclePlay className="text-status-success" />
    ) : bot.state === 'paused' ? (
      <CirclePause />
    ) : (
      <CircleDashed />
    )
  return (
    <SettingsInsetGroup title={t('cloudBots.status.title', 'Status')}>
      <SettingsInsetRow
        icon={icon}
        title={copy.title}
        detail={copy.detail}
        wrapDetail
        end={
          canEnable ? (
            <Button type="button" size="xs" disabled={handlers.busy} onClick={handlers.enable}>
              {t('cloudBots.status.enable', 'Turn on')}
            </Button>
          ) : canPause ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={handlers.busy}
              onClick={handlers.pause}
            >
              {t('cloudBots.status.pause', 'Pause')}
            </Button>
          ) : undefined
        }
      />
    </SettingsInsetGroup>
  )
}
