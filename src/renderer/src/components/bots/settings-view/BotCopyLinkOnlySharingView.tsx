// Main-branch Settings › Sharing view when team sharing is off: Share bot… or the live copy link.
import { ExternalLink, Link2, Loader2, Share2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import { BotShareOfflineRow, BotShareUpdatedLine } from '../sharing/BotShareDialog'
import type { LinkRead } from '../sharing/use-bot-share-link'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'
import { appStoreActions } from '@/store/actions'
import { copyLinkText } from '@/lib/clipboard/copy-link-text'

export function BotCopyLinkOnlySharingView({
  bot,
  read,
  reread,
  onShare
}: {
  bot: Bot
  read: LinkRead
  reread: () => void
  onShare: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const openSettingsPage = appStoreActions.openSettingsPage
  const manageLinks = (
    <SettingsInsetGroup>
      <SettingsInsetRow
        icon={<ExternalLink />}
        title={t('bots.share.manageLinks', 'Manage links')}
        onOpen={() => {
          openSettingsTarget({ pane: 'shared-links', repoId: null })
          openSettingsPage()
        }}
      />
    </SettingsInsetGroup>
  )
  const shareButton = (label: string) => (
    <Button variant="outline" size="sm" onClick={onShare}>
      {label}
    </Button>
  )
  const link = read.kind === 'read' ? read.link : null
  if (!link) {
    return (
      <>
        <SettingsInsetGroup>
          <SettingsInsetRow
            icon={<Share2 />}
            title={
              read.kind === 'read'
                ? t('bots.share.notShared', 'Not shared')
                : t('bots.settingsView.sharing', 'Sharing')
            }
            detail={t('bots.share.description', 'Anyone with the link can make a copy.')}
            wrapDetail
            wrapEnd="button"
            end={
              <Button size="sm" onClick={onShare}>
                {t('bots.share.shareBot', 'Share bot…')}
              </Button>
            }
          />
        </SettingsInsetGroup>
        {read.kind === 'offline' ? (
          <BotShareOfflineRow error={read.error} onRetry={reread} />
        ) : null}
        {read.kind === 'loading' ? (
          <SettingsInsetGroup>
            <SettingsInsetRow
              icon={<Loader2 className="animate-spin" />}
              title={t('bots.share.loadingLinks', 'Loading shared links…')}
              muted
            />
          </SettingsInsetGroup>
        ) : null}
        {read.kind === 'read' ? manageLinks : null}
      </>
    )
  }
  const [origin = ''] = link.url.match(/^https?:\/\/[^/]+/) ?? []
  return (
    <>
      <SettingsInsetGroup>
        <div
          data-inset-row=""
          data-row-icon=""
          className="flex min-w-0 flex-wrap items-start gap-2 px-3 py-2.5 text-[13px]"
        >
          <Link2 className="mt-px size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block leading-[18px] font-medium wrap-anywhere">
              {t('bots.share.isShared', '{{name}} is shared', { name: bot.name })}
            </span>
            <span className="block text-xs leading-4 break-words text-muted-foreground">
              <BotShareUpdatedLine updatedAt={link.updatedAt} upToDate={null} />
            </span>
          </span>
          <span className="basis-full font-mono text-xs leading-4 wrap-anywhere text-muted-foreground select-text">
            {origin}
            <wbr />
            {link.url.slice(origin.length)}
          </span>
          <div className="flex basis-full flex-wrap gap-1.5 @max-[320px]/settings-view:flex-col">
            <CopyTextButton
              showLabel
              variant="default"
              size="sm"
              text={link.url}
              writeText={copyLinkText}
              label={t('bots.share.copyLink', 'Copy link')}
            />
            {shareButton(t('bots.share.manageSharing', 'Manage sharing…'))}
          </div>
        </div>
      </SettingsInsetGroup>
      {manageLinks}
    </>
  )
}
