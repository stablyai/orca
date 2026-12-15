import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'

/** The first time a remote SSH host drives a tab: Stop, optionally revoke, or acknowledge. */
export function RemoteHostBrowserControlToastCard({
  host,
  canDisallow,
  onStop,
  onDisallow,
  onDismiss
}: {
  host: string
  canDisallow: boolean
  onStop: () => void
  onDisallow: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Card size="notice" role="complementary" className="relative w-full max-w-[26rem]">
      <NoticeCloseButton label={t('common.close', 'Close')} onClick={onDismiss} />
      <div className="flex flex-col gap-2 p-3.5 text-popover-foreground">
        <p className="text-[13px] leading-snug font-semibold break-words">
          {t('remoteHostBrowserControl.title', '{{host}} is controlling a browser tab', { host })}
        </p>
        <p className="text-[12.5px] leading-snug text-[var(--notice-description)] break-words">
          {t(
            'remoteHostBrowserControl.description',
            'Agents on this SSH host can open and use Orca browser tabs in its workspaces. Tabs it controls show its name. You can change this in Settings > SSH.'
          )}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <Button variant="outline" size="xs-notice" onClick={onStop}>
            {t('remoteHostBrowserControl.stop', 'Stop')}
          </Button>
          {canDisallow ? (
            <Button variant="outline" size="xs-notice" onClick={onDisallow}>
              {t('remoteHostBrowserControl.disallow', 'Don’t allow')}
            </Button>
          ) : null}
          <Button variant="default" size="xs-notice" className="ml-auto" onClick={onDismiss}>
            {t('remoteHostBrowserControl.gotIt', 'Got it')}
          </Button>
        </div>
      </div>
    </Card>
  )
}
