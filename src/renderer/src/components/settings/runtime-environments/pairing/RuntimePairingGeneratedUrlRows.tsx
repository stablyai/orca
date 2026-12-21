import { Check, Copy } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { runtimePairingBrowserScheme } from './runtime-pairing-link-state'

export function GeneratedUrlRow({
  label,
  description,
  value,
  copied,
  onCopy
}: {
  label: string
  description?: string
  value: string
  copied: boolean
  onCopy: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-background/70 px-2 py-1.5">
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-[11px] text-muted-foreground">
          {value}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onCopy}
          aria-label={t(
            'auto.components.settings.RuntimePairingGeneratedUrlRows.0495f68959',
            'Copy {{value0}}',
            { value0: label }
          )}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </Button>
        <span role="status" className="sr-only">
          {copied && t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')}
        </span>
      </div>
    </div>
  )
}

export function BrowserLinkRow({
  value,
  requireHttps,
  copied,
  onCopy
}: {
  value: string | null
  requireHttps: boolean
  copied: boolean
  onCopy: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const scheme = runtimePairingBrowserScheme(value, requireHttps)
  if (value && scheme) {
    return (
      <GeneratedUrlRow
        label={t(
          'auto.components.settings.RuntimePairingUrlGenerator.browserLinkScheme',
          'Browser link ({{scheme}})',
          { scheme }
        )}
        description={t(
          'auto.components.settings.RuntimePairingUrlGenerator.1ca2e5194d',
          'Use this URL from a browser that can reach the selected address.'
        )}
        value={value}
        copied={copied}
        onCopy={() => onCopy(value)}
      />
    )
  }
  return (
    <div className="space-y-1">
      <Label>
        {t('auto.components.settings.RuntimePairingUrlGenerator.browserLinkLabel', 'Browser link')}
      </Label>
      <div className="rounded-md border border-border/60 px-2 py-1.5">
        <p className="text-xs text-muted-foreground">
          {value
            ? t(
                'auto.components.settings.RuntimePairingUrlGenerator.httpsRequired',
                'This address requires HTTPS. In Custom address, enter the wss:// URL of your HTTPS reverse proxy or the loopback address of an authenticated tunnel.'
              )
            : t(
                'auto.components.settings.RuntimePairingUrlGenerator.f7cafdc9f3',
                'Browser link unavailable in this build. The pairing URL still works for Orca clients.'
              )}
        </p>
      </div>
    </div>
  )
}
