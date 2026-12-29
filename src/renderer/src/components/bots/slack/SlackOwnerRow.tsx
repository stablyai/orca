import React, { useId } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'
import { WhoCanAskOwnerRow } from '../access/BotWhoCanAskInsetList'
import { openSlackSignIn } from '../connectors/account-link-open'
import { BotOwnerAvatar } from '../connectors/bot-connector-people'
import { slackOwnerFace } from './slack-owner-face'

/** The bot's owner in one workspace: Link while Slack doesn't know them there, else who they are. */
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
  const face = slackOwnerFace(slack, bot.shareViewer, owner)
  if (face.kind === 'person') {
    return (
      <WhoCanAskOwnerRow
        owner={face.name}
        picture={face.known ? { url: face.avatarUrl } : undefined}
        note={face.unlinked ? t('settings.linkedAccounts.none', 'Not linked') : undefined}
      />
    )
  }
  // A browser window's sign-in can't come back to the computer.
  const web = isPairedWebClientWindow()
  const title = web
    ? t('bots.slack.owner.onComputer', 'Link Slack on your computer')
    : t('bots.slack.link.title', 'Link your Slack account')
  const slot = '{bot}'
  const [before, after] = t('bots.slack.owner.why', 'So {{name}} knows it is you here.', {
    name: slot
  }).split(slot)
  return (
    <div data-inset-row="" className="flex min-h-14 min-w-0 items-center gap-2.5 px-3 py-2">
      <span className="size-5.5 shrink-0">
        <BotOwnerAvatar />
      </span>
      <div className="min-w-0 flex-1">
        <p id={titleId} className="text-[13px] leading-[18px] font-medium">
          {title}
        </p>
        <p className="mt-px flex min-w-0 text-xs leading-4 whitespace-pre text-muted-foreground">
          <span className="shrink-0">{before}</span>
          {/* The name is cut first, the words after it only once none of it is left to cut. */}
          <span className="min-w-0 shrink-[99999] truncate">{bot.name}</span>
          <span className="min-w-0 overflow-hidden text-ellipsis">{after}</span>
        </p>
      </div>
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
