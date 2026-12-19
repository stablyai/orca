// @protected-copy: drawn inside the security-surface setup dialog
// A paired computer's app is made: open Slack's approval page in a browser, or copy its link for
// another device. Slack returns to Orca Cloud, never to a computer, so either way finishes it.
import React from 'react'
import { Check, Copy, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useTranslate } from '@/i18n/use-translate'
import type { SlackInstallLink } from './slack-install-link'

export function SlackApproveStep({
  hostName,
  link,
  copied,
  copyFailed = false,
  openAction,
  onCopy,
  onNewLink
}: {
  /** The computer the bot runs on; null in a paired web window, whose bots share its one server. */
  hostName: string | null
  link: SlackInstallLink
  /** Copy link was used: the dialog waits for Slack. */
  copied: boolean
  /** The clipboard refused the copy: the link waits in the field to copy by hand. */
  copyFailed?: boolean
  /** Opens the link in a browser; its menu's Copy link calls `onCopy`. */
  openAction?: React.ReactNode
  /** `byHand`: copied from the field, so the clipboard already has the link. */
  onCopy: (byHand?: boolean) => Promise<void>
  /** A fresh link while a copied one waits: a declined approval, or a link with no end time. */
  onNewLink: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const until =
    link.expiresAt === null
      ? null
      : uiDateTimeFormat({ hour: 'numeric', minute: '2-digit' }).format(link.expiresAt)
  const note = hostName
    ? until
      ? t(
          'bots.slack.approve.noteUntil',
          'Works once, until {{time}}. Sign in to Slack as yourself there; Quibo Cloud passes the approval back to {{host}}.',
          { time: until, host: hostName }
        )
      : t(
          'bots.slack.approve.note',
          'Works once. Sign in to Slack as yourself there; Quibo Cloud passes the approval back to {{host}}.',
          { host: hostName }
        )
    : until
      ? t(
          'bots.slack.approve.noteUntilHere',
          'Works once, until {{time}}. Sign in to Slack as yourself there.',
          { time: until }
        )
      : t('bots.slack.approve.noteHere', 'Works once. Sign in to Slack as yourself there.')
  return (
    <div className="space-y-4">
      <p className="text-sm">
        {t('bots.slack.setup.ready', 'Your Slack app is ready. Approve it in Slack to finish.')}
      </p>
      {openAction}
      {/* A copied link keeps its field in view while the dialog waits for it. */}
      {copied ? (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Input
              readOnly
              value={link.authorizeUrl}
              aria-label={t('bots.slack.approve.linkLabel', 'Slack approval link')}
              variant="code"
              className="min-w-0 flex-1"
              onFocus={(event) => event.currentTarget.select()}
              // Copying by hand is as good as Copy link; writing the clipboard here would loop.
              onCopy={() => void onCopy(true)}
            />
            <Button type="button" variant="outline" onClick={() => void onCopy()}>
              {copyFailed ? <Copy /> : <Check />}
              {copyFailed
                ? t('bots.slack.setup.copyLink', 'Copy link')
                : t('bots.slack.approve.copied', 'Copied')}
            </Button>
          </div>
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {t('bots.slack.setup.waiting', 'Waiting for Slack…')}
            {/* A declined or unanswered approval never ends this wait on its own. */}
            <Button type="button" variant="link-muted" size="inline" onClick={onNewLink}>
              {t('bots.slack.setup.newLink', 'Get a new link')}
            </Button>
          </p>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">{note}</p>
    </div>
  )
}
