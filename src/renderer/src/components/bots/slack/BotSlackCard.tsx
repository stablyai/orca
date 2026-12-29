import React, { useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotSlack, slackTeamState, useBotSlack } from '@/lib/bot-slack-state'
import { botSlackCalls } from '@/lib/bot-connector-host-calls'
import { useBotHostHas } from '@/lib/bot-host-status'
import { openConnectorPageByDefault } from '@/lib/connector-page-browser-open'
import type { Bot } from '../../../../../shared/bot-types'
import { BOTS_SLACK_SCOPED_REMOVE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { connectorAddAccessLabel } from '../connectors/bot-connectors'
import { useConnectorSetup } from '../connectors/ConnectorSetupDialogs'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { BotConnectorRow, type BotConnectorFix } from '../connectors/BotConnectorRow'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { botSlackErrorMessage, slackHowToAsk } from './bot-slack-copy'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { useOwnedSlackSetup } from './slack-setup-request'
import { BotSlackSection } from './BotSlackSection'
import { useSlackWhoCanAsk } from './use-slack-who-can-ask'
import { slackCardFace, type SlackCardFace } from './bot-slack-card-face'

function slackAppSettingsUrl(appId: string): string {
  return `https://api.slack.com/apps/${encodeURIComponent(appId)}`
}

/**
 * Settings › Bots › Connectors › one Slack workspace: the bot's app there, how to ask it, and its
 * people there with access. No team: a bot whose app was removed but whose Slack people remain.
 */
export function BotSlackCard({
  bot,
  teamId,
  title,
  defaultOpen
}: {
  bot: Bot
  teamId?: string
  /** The row's title from the bot's connector list; see botConnectorTitles. */
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const view = useBotSlack(bot)
  const confirm = useConfirmationDialog()
  // Another workspace, through the same setup as Add connector.
  const addAccess = useConnectorSetup(bot)
  const [removing, setRemoving] = useState(false)
  const hostName = useBotHostLabel(bot.hostId)
  const face = slackCardFace(view, teamId, hostName)
  const people = useSlackWhoCanAsk(bot, teamId)
  const team = view.status === 'ready' ? slackTeamState(view.slack, teamId) : null
  const installed = team?.state === 'installed' ? team : null
  const legacyTeam = installed ?? (teamId !== undefined && team && 'teamId' in team ? team : null)
  const scopedRemove = useBotHostHas(bot.hostId, BOTS_SLACK_SCOPED_REMOVE_RUNTIME_CAPABILITY)
  const removeTeamId = legacyTeam?.teamId ?? (scopedRemove ? teamId : undefined)
  const removePlace = face.workspace ?? removeTeamId ?? 'Slack'

  const remove = async (): Promise<void> => {
    if (removeTeamId === undefined) {
      return
    }
    const confirmed = await confirm({
      title: t('bots.slack.connection.removeFromTitle', 'Remove {{name}} from {{place}}?', {
        name: bot.name,
        place: removePlace
      }),
      description: t(
        'bots.slack.connection.removeNote',
        'Removing stops new work from Slack. It does not delete the app in Slack.'
      ),
      confirmLabel: t('bots.slack.connection.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    setRemoving(true)
    const result = await botSlackCalls(bot.hostId).remove(
      { botId: bot.id, teamId: removeTeamId },
      legacyTeam === null
    )
    setRemoving(false)
    if (!result.ok) {
      toast.error(botSlackErrorMessage(result, hostName))
    }
    await refreshBotSlack(bot)
  }

  const openSlackSetup = useOwnedSlackSetup(bot)
  const openSetup = (): void => openSlackSetup(teamId)
  const fixes: Record<NonNullable<SlackCardFace['next']>, BotConnectorFix> = {
    retry: {
      label: t('bots.slack.setup.retry', 'Try again'),
      onClick: () => void refreshBotSlack(bot)
    },
    add: { label: t('bots.slack.connection.add', 'Add to Slack'), onClick: openSetup },
    finish: {
      label: t('bots.slack.connection.finish', 'Finish setup'),
      onClick: openSetup
    },
    update: {
      label: t('bots.slack.connection.update', 'Update in Slack'),
      onClick: openSetup
    }
  }

  return (
    <BotConnectorRow
      connector={{ id: 'slack', Icon: SlackIcon }}
      name={title ?? 'Slack'}
      description={face.description}
      status={face.status}
      checking={view.status === 'loading'}
      fix={face.next ? fixes[face.next] : null}
      bot={bot}
      howToAsk={slackHowToAsk(bot)}
      people={people}
      pageLine={
        installed ? (
          <BotHowToAsk
            plain
            text={t('bots.slack.mentionLine', 'Mention <code>@{{name}}</code> in a channel or DM', {
              name: bot.name,
              ...HOW_TO_ASK_ESCAPED
            })}
          />
        ) : undefined
      }
      note={installed ? face.description : null}
      body={installed ? <BotSlackSection bot={bot} slack={installed} /> : undefined}
      defaultOpen={defaultOpen}
      add={
        installed
          ? { label: connectorAddAccessLabel('slack'), onClick: () => addAccess.start('slack') }
          : null
      }
      link={
        installed
          ? {
              label: t('bots.slack.connection.appSettings', 'Slack app settings'),
              onClick: () =>
                void openConnectorPageByDefault('cloud', bot, slackAppSettingsUrl(installed.appId))
            }
          : null
      }
      update={
        installed?.updateAvailable && !installed.updateNeeded
          ? {
              label: t('bots.slack.connection.updatePermissions', 'Update Slack permissions…'),
              onClick: openSetup
            }
          : null
      }
      remove={
        removeTeamId !== undefined
          ? {
              label: t('bots.connector.removeFrom', 'Remove from {{place}}…', {
                place: face.workspace ?? 'Slack'
              }),
              onSelect: () => void remove(),
              disabled: removing
            }
          : null
      }
    >
      {addAccess.dialogs}
    </BotConnectorRow>
  )
}
