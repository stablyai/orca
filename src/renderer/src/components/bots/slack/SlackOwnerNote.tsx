import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'
import { openSlackSignIn } from '../connectors/account-link-open'
import { BotConnectorNotes } from '../connectors/BotConnectorNotes'

/** While the bot doesn't know its owner in a workspace: a button for the owner, a line for a teammate. */
export function SlackOwnerNote({
  bot,
  slack,
  onSignIn
}: {
  bot: Bot
  slack: ConnectorBotSlackState | null
  onSignIn?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (slack?.state !== 'installed' || !slack.needsOwner) {
    return null
  }
  const { name, shareViewer } = bot
  const place = slack.teamName ?? slack.teamId
  const owner = shareViewer?.ownerName
  const note = !shareViewer
    ? {
        text: t(
          'bots.slack.owner.signIn',
          'Sign in to Slack once, so that {{name}} knows you in {{place}}.',
          { name, place }
        ),
        button: {
          label: t('bots.slack.owner.button', 'Sign in to Slack'),
          onClick: () => {
            onSignIn?.()
            openSlackSignIn(bot.hostId, { id: slack.teamId, name: place })
          }
        }
      }
    : {
        text: owner
          ? t(
              'bots.slack.owner.hasTo',
              '{{owner}} has to sign in to Slack once. Until then {{name}} doesn’t know its owner in {{place}}.',
              { owner, name, place }
            )
          : t(
              'bots.slack.owner.unnamed',
              'The owner of this bot has to sign in to Slack once. Until then {{name}} doesn’t know them in {{place}}.',
              { name, place }
            )
      }
  return (
    <div>
      <BotConnectorNotes notes={[{ key: 'owner', ...note }]} />
    </div>
  )
}
