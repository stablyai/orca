import { useEffect, useState } from 'react'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { Button } from '../../../ui/button'

export function QoderLoginLinkNotice(): React.JSX.Element | null {
  const t = useTranslate()
  const [url, setUrl] = useState<string | null>(null)
  const { copyText, status } = useClipboardTextCopyFeedback(url ?? '')

  useEffect(() => {
    let active = true
    const unsubscribe = window.api.qoderAccounts.onPendingLoginUrlChanged((next) => {
      if (active) {
        setUrl(next)
      }
    })
    void window.api.qoderAccounts
      .getPendingLoginUrl()
      .then((initial) => {
        if (active) {
          setUrl(initial)
        }
      })
      .catch(() => {})
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  if (!url) {
    return null
  }
  return (
    <div className="space-y-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2">
      <p className="text-xs text-muted-foreground">
        {t(
          'accounts.qoder.loginLinkPending',
          'Qoder opened this sign-in link in your browser. Copy it to finish signing in somewhere else — a private window, or another profile.'
        )}
      </p>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate rounded bg-muted px-1.5 py-1 font-mono text-[11px] text-foreground/80">
          {url}
        </span>
        <Button variant="outline" size="xs" onClick={() => void copyText()}>
          {status === 'copied' ? <Check /> : <Copy />}
          {status === 'copied'
            ? t('auto.components.settings.AccountsPane.codexLoginLinkCopied', 'Copied')
            : t('auto.components.settings.AccountsPane.codexLoginLinkCopy', 'Copy link')}
        </Button>
        <Button variant="ghost" size="xs" onClick={() => void window.api.shell.openUrl(url)}>
          <ExternalLink />
          {t('auto.components.settings.AccountsPane.codexLoginLinkOpen', 'Open')}
        </Button>
      </div>
    </div>
  )
}
