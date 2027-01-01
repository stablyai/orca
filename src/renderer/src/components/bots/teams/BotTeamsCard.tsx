// One Microsoft company the assistant is in, or is being set up in: its row and its page.
import React, { useState } from 'react'
import { toast } from 'sonner'
import { TeamsIcon } from '@/components/icons/TeamsIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botTeamsCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotTeams, useBotTeams, useTeamsOffer } from '@/lib/bots/connectors/bot-teams-state'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { openConnectorPageByDefault } from '@/lib/bots/connectors/connector-page-browser-open'
import type { Bot, BotTeamsLink } from '#shared/bot-types'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import { connectorAddAccessLabel } from '../connectors/bot-connectors'
import { BotConnectorSection } from '../connectors/bot-connector-people'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { BotConnectorRow } from '../connectors/BotConnectorRow'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { teamsCardFace } from './bot-teams-card-face'
import { botTeamsErrorMessage, TEAMS_URL } from './bot-teams-copy'
import { BotTeamsNotes } from './BotTeamsNotes'
import { useTeamsName } from './use-teams-name'
import {
  hasTeamsRoom,
  openTeamsLeftover,
  openTeamsSetup,
  openTeamsUpdate
} from './teams-setup-request'
import { useTeamsWhoCanAsk } from './use-teams-who-can-ask'

const TEAMS = { id: 'teams', Icon: TeamsIcon } as const
// Before these the company's Teams has never seen the app.
const NEVER_HANDED_IN = new Set(['consent', 'allowed', 'making', 'failed'])

function useDisconnectTeams(bot: Bot, link: BotTeamsLink) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const hostName = useBotHostLabel(bot.hostId)
  const [disconnecting, setDisconnecting] = useState(false)
  const { name } = bot
  const { companyId, domain, state } = link
  const disconnect = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.teams.disconnect.title', 'Disconnect {{name}} from {{company}}?', {
        name,
        company: domain ?? 'Microsoft Teams'
      }),
      description: NEVER_HANDED_IN.has(state)
        ? t('bots.teams.disconnect.unfinished', 'This ends the setup of {{name}} in Teams.', {
            name
          })
        : t(
            'bots.teams.disconnect.note',
            '{{name}} stops answering in Teams at once. It stays in your company’s list of Teams apps until an admin removes it there.',
            { name }
          ),
      confirmLabel: t('bots.teams.disconnect.confirm', 'Disconnect'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    setDisconnecting(true)
    const result = await botTeamsCalls(bot.hostId).disconnect({ botId: bot.id, companyId })
    setDisconnecting(false)
    if (!result.ok) {
      toast.error(botTeamsErrorMessage(result.error, hostName))
    } else if (result.value) {
      openTeamsLeftover(bot, { adminUrl: result.value.adminUrl, domain })
    }
    await refreshBotTeams(bot)
  }
  return { disconnect, disconnecting }
}

export function BotTeamsCard({
  bot,
  link,
  title
}: {
  bot: Bot
  link: BotTeamsLink
  title?: BotConnectorTitle
}): React.JSX.Element {
  const t = useTranslate()
  const hostName = useBotHostLabel(bot.hostId)
  const view = useBotTeams(bot)
  const face = teamsCardFace(bot, link, view, hostName)
  const people = useTeamsWhoCanAsk(bot, link)
  const { disconnect, disconnecting } = useDisconnectTeams(bot, {
    ...link,
    state: face.company.state
  })
  const { name } = bot
  const { actionUrl, state } = face.company
  const { shown, filesNeedUpdate, read } = useTeamsName(bot, link.companyId, face.reachable)
  const offer = useTeamsOffer(bot.hostId, false)
  const maySetUp = face.ready && offer.status === 'on' && offer.setUp
  // Without its owner's sign-in it answers nobody, so nothing says how to ask it.
  const answers = face.reachable && !face.ownerNote
  const openSetup = (): void => void openTeamsSetup(bot, link.companyId)
  const howToAsk = t(
    'bots.teams.howToAsk',
    'Mention <code>@{{name}}</code> in a channel it is in, or send it a direct message.',
    { name, ...HOW_TO_ASK_ESCAPED }
  )
  const finish = {
    label: t('bots.slack.connection.finish', 'Finish setup'),
    onClick: openSetup,
    listOnly: true
  }
  const update = {
    label: t('bots.teams.update.button', 'Update in Teams'),
    onClick: () =>
      void openTeamsUpdate(bot, link.companyId, {
        oldName: shown === 'old',
        files: filesNeedUpdate
      }),
    listOnly: true
  }
  const retry = {
    label: t('bots.slack.setup.retry', 'Try again'),
    onClick: () => void refreshBotTeams(bot)
  }
  return (
    <BotConnectorRow
      bot={bot}
      connector={TEAMS}
      name={title ?? 'Microsoft Teams'}
      description={face.description}
      status={
        // Whoever can't finish it still sees that something is left.
        face.next === 'finish' && !maySetUp
          ? {
              label: t('bots.teams.status.making', 'Setting up'),
              tone: 'neutral',
              listOnly: true
            }
          : face.status
      }
      fix={
        face.next === 'retry'
          ? retry
          : face.next === 'finish' && maySetUp
            ? finish
            : shown === 'old' || filesNeedUpdate
              ? update
              : null
      }
      lead={
        <BotTeamsNotes
          name={name}
          problem={
            face.problem
              ? {
                  // Whoever can't sign in is told who can.
                  text:
                    state === 'allowed' && face.ready && !maySetUp
                      ? botTeamsErrorMessage('owner_sets_up', hostName)
                      : face.problem,
                  button: maySetUp
                    ? {
                        label:
                          face.next === 'finish'
                            ? finish.label
                            : t('bots.teams.connection.openSetup', 'Open setup'),
                        onClick: openSetup
                      }
                    : undefined
                }
              : null
          }
          ownerNote={
            face.ownerNote
              ? {
                  text: face.ownerNote,
                  // Over a problem's button, which opens the same setup, a second one is too many.
                  button: maySetUp && !bot.shareViewer && !face.problem ? finish : undefined
                }
              : null
          }
          update={shown === 'old' || filesNeedUpdate ? update : null}
          oldName={shown === 'old'}
          files={filesNeedUpdate}
          onUpdated={shown === 'updated' ? read : null}
          unreadableTeams={face.company.unreadableTeams}
        />
      }
      howToAsk={howToAsk}
      people={people}
      body={
        <>
          {answers ? (
            <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
              <p className="mb-3 text-xs leading-5 text-muted-foreground">
                <BotHowToAsk text={howToAsk} />
              </p>
            </BotConnectorSection>
          ) : null}
          <BotWhoCanAskInsetList bot={bot} service={people} />
        </>
      }
      add={
        maySetUp && state === 'installed' && hasTeamsRoom(bot)
          ? { label: connectorAddAccessLabel('teams'), onClick: () => void openTeamsSetup(bot) }
          : null
      }
      link={
        answers
          ? {
              label: t('bots.teams.openInTeams', 'Open in Teams'),
              onClick: () => void openConnectorPageByDefault('cloud', bot, actionUrl ?? TEAMS_URL)
            }
          : null
      }
      remove={{
        label: link.domain
          ? t('bots.teams.disconnect.from', 'Disconnect from {{company}}…', {
              company: link.domain
            })
          : t('bots.teams.disconnect.menu', 'Disconnect…'),
        onSelect: () => void disconnect(),
        disabled: disconnecting
      }}
    />
  )
}
