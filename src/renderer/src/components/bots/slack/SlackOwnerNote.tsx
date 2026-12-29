import React from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { LinkedAccountRow } from '@/components/settings/accounts/orca/LinkedAccountRow'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'
import { openSlackSignIn } from '../connectors/account-link-open'
import { BotConnectorSection } from '../connectors/bot-connector-people'

/** While the bot doesn't know its owner in a workspace: Settings' "not linked" row, or a line for a teammate. */
export function SlackOwnerNote({
  bot,
  slack,
  onLink
}: {
  bot: Bot
  slack: ConnectorBotSlackState | null
  onLink?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (slack?.state !== 'installed' || !slack.needsOwner) {
    return null
  }
  const { name, shareViewer } = bot
  const place = slack.teamName ?? slack.teamId
  // A browser window's sign-in can't come back to the computer.
  const web = isPairedWebClientWindow()
  return (
    <div>
      <BotConnectorSection>
        {shareViewer ? (
          <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
            {shareViewer.ownerName
              ? t('bots.slack.owner.theirs', '{{owner}}’s Slack account is not linked yet.', {
                  owner: shareViewer.ownerName
                })
              : t('bots.slack.owner.unnamed', 'The owner’s Slack account is not linked yet.')}
          </p>
        ) : (
          <LinkedAccountRow
            inset
            source="slack"
            title={t('bots.slack.owner.title', 'Your Slack account')}
            note={
              web
                ? t('bots.slack.owner.onComputer', 'Not linked. Link it on your computer.')
                : t(
                    'bots.slack.owner.notLinked',
                    'Not linked. {{name}} doesn’t know you in {{place}}.',
                    { name, place }
                  )
            }
          >
            {web ? null : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  onLink?.()
                  openSlackSignIn(bot.hostId, { id: slack.teamId, name: place })
                }}
              >
                {t('settings.linkedAccounts.link', 'Link')}
              </Button>
            )}
          </LinkedAccountRow>
        )}
      </BotConnectorSection>
    </div>
  )
}
