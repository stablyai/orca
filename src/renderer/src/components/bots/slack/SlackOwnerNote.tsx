import React from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'
import { openSlackSignIn } from '../connectors/account-link-open'
import { BotConnectorSection } from '../connectors/bot-connector-people'

/** While the bot doesn't know its owner in a workspace: a button to link their account, or a line for a teammate. */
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
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
              <p className="text-[13px] font-medium">
                {t('bots.slack.owner.line', '{{name}} doesn’t recognize you in {{place}} yet', {
                  name,
                  place
                })}
              </p>
              {web ? (
                <p className="text-xs text-muted-foreground">
                  {t('bots.slack.owner.onComputer', 'Link Slack on your computer')}
                </p>
              ) : null}
            </div>
            {web ? null : (
              <Button
                size="xs"
                variant="outline"
                aria-label={t('bots.slack.owner.button', 'Link Slack account')}
                onClick={() => {
                  onLink?.()
                  openSlackSignIn(bot.hostId, { id: slack.teamId, name: place })
                }}
              >
                {t('settings.linkedAccounts.link', 'Link')}
              </Button>
            )}
          </div>
        )}
      </BotConnectorSection>
    </div>
  )
}
