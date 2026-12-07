import React, { useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotSlack, slackTeamState, useBotSlack } from '@/lib/bot-slack-state'
import { botSlackCalls } from '@/lib/bot-connector-host-calls'
import { useBotHostHas } from '@/lib/bot-host-status'
import { openBotHostPageOrSay } from '@/lib/bot-host-page'
import { useHostOrcaAccount } from '@/lib/signed-in-orca-account'
import { otherAccountOwner } from '../../../../../shared/bot-link-owners'
import { botSlackApps, type Bot } from '../../../../../shared/bot-types'
import { BOTS_SLACK_SCOPED_REMOVE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { connectorAddAccessLabel } from '../bot-connectors'
import { useConnectorSetup } from '../ConnectorSetupDialogs'
import { BotConnectorRow, type BotConnectorFix } from '../BotConnectorRow'
import { otherAccountWhoCanAsk } from '../BotWhoCanAskList'
import { otherAccountConnectorFace } from '../orca-cloud-sign-in'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { botSlackErrorMessage, slackHowToAsk } from './bot-slack-copy'
import { useBotHostLabel } from '../use-bot-host-label'
import { useOwnedSlackSetup } from './slack-setup-request'
import { BotSlackSection } from './BotSlackSection'
import { useSlackWhoCanAsk } from './use-slack-who-can-ask'
import { slackCardFace, type SlackCardFace } from './bot-slack-card-face'

export { slackCardFace }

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
  const account = useHostOrcaAccount(bot.hostId)
  const link =
    botSlackApps(bot).find((app) => teamId === undefined || app.teamId === teamId) ?? null
  const otherOwner = otherAccountOwner(link, account.userId)
  const ownerPending = !account.settled
  const locked = Boolean(otherOwner) || ownerPending
  const face: SlackCardFace = otherOwner
    ? { workspace: null, ...otherAccountConnectorFace(otherOwner), next: null }
    : slackCardFace(view, teamId, hostName)
  const basePeople = useSlackWhoCanAsk(bot, teamId)
  const people = locked ? otherAccountWhoCanAsk(basePeople) : basePeople
  const team = !otherOwner && view.status === 'ready' ? slackTeamState(view.slack, teamId) : null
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
      toast.error(botSlackErrorMessage(result.error, hostName))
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
      checking={!otherOwner && (ownerPending || view.status === 'loading')}
      fix={!locked && face.next ? fixes[face.next] : null}
      bot={bot}
      howToAsk={slackHowToAsk(bot)}
      people={people}
      body={
        installed && !ownerPending ? <BotSlackSection bot={bot} slack={installed} /> : undefined
      }
      defaultOpen={defaultOpen}
      add={
        installed && !ownerPending
          ? { label: connectorAddAccessLabel('slack'), onClick: () => addAccess.start('slack') }
          : null
      }
      link={
        installed
          ? {
              label: t('bots.slack.connection.appSettings', 'Slack app settings'),
              onClick: () =>
                openBotHostPageOrSay(bot.hostId, slackAppSettingsUrl(installed.appId), {
                  bot,
                  local: 'system'
                })
            }
          : null
      }
      update={
        installed?.updateAvailable && !installed.updateNeeded && !ownerPending
          ? {
              label: t('bots.slack.connection.updatePermissions', 'Update Slack permissions…'),
              onClick: openSetup
            }
          : null
      }
      remove={
        otherOwner || removeTeamId !== undefined
          ? {
              label: t('bots.connector.removeFrom', 'Remove from {{place}}…', {
                place: face.workspace ?? 'Slack'
              }),
              onSelect: () => void remove(),
              disabled: locked || removing
            }
          : null
      }
    >
      {addAccess.dialogs}
    </BotConnectorRow>
  )
}
