import { ExternalLink } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '../../../ui/button'
import { useCodexPendingLoginUrl } from './use-codex-pending-login-url'

/** Expose in-flight login links so users can finish in a different browser. */
export function CodexLoginLinkNotice(): React.JSX.Element | null {
  const t = useTranslate()
  const url = useCodexPendingLoginUrl()
  if (!url) {
    return null
  }
  return (
    <div className="space-y-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2">
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.AccountsPane.codexLoginLinkPending',
          'Open this link in the browser or profile you want to use to sign in to Codex.'
        )}
      </p>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate rounded bg-muted px-1.5 py-1 font-mono text-[11px] text-foreground/80">
          {url}
        </span>
        <CopyTextButton
          variant="outline"
          size="icon-xs"
          text={url}
          label={t('auto.components.settings.AccountsPane.codexLoginLinkCopy', 'Copy link')}
        />
        <Button variant="ghost" size="xs" onClick={() => void window.api.shell.openUrl(url)}>
          <ExternalLink />
          {t('auto.components.settings.AccountsPane.codexLoginLinkOpen', 'Open')}
        </Button>
      </div>
    </div>
  )
}
