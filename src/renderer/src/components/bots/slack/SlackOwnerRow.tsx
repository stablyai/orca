import React, { useId } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'
import { WhoCanAskOwnerRow } from '../access/BotWhoCanAskInsetList'
import { openSlackSignIn } from '../connectors/account-link-open'
import { BotOwnerAvatar } from '../connectors/bot-connector-people'

/** The bot's owner in one workspace that doesn't know them: Link, or to a teammate that they aren't linked. */
export function SlackOwnerRow({
  bot,
  slack,
  owner,
  onLink
}: {
  bot: Bot
  slack: Extract<ConnectorBotSlackState, { state: 'installed' }>
  owner: string
  onLink?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  if (bot.shareViewer) {
    return (
      <WhoCanAskOwnerRow
        owner={bot.shareViewer.ownerName || owner}
        note={t('settings.linkedAccounts.none', 'Not linked')}
      />
    )
  }
  // A browser window's sign-in can't come back to the computer.
  const web = isPairedWebClientWindow()
  const title = web
    ? t('bots.slack.owner.onComputer', 'Link Slack on your computer')
    : t('bots.slack.link.title', 'Link your Slack account')
  return (
    <div data-inset-row="" className="flex min-h-11 min-w-0 items-center gap-2.5 px-3 py-2">
      <span className="size-5.5 shrink-0">
        <BotOwnerAvatar />
      </span>
      <p id={titleId} className="min-w-0 flex-1 text-[13px] font-medium">
        {title}
      </p>
      {web ? null : (
        <Button
          size="xs"
          variant="outline"
          aria-describedby={titleId}
          onClick={() => {
            onLink?.()
            openSlackSignIn(bot.hostId, {
              id: slack.teamId,
              name: slack.teamName ?? slack.teamId
            })
          }}
        >
          {t('settings.linkedAccounts.link', 'Link')}
        </Button>
      )}
    </div>
  )
}
